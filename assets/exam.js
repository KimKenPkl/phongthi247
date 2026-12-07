/* exam.js – Phòng thi chuẩn QBank Quốc tế (UWorld / AMBOSS / Bluebook Digital SAT):
 * - Bố cục 2 Cột (Main Question Workspace + Sticky Navigator Sidebar có lọc Tất cả/Chưa làm/Đánh dấu)
 * - Công cụ Gạch loại trừ phương án sai (Strikethrough Eliminator ✂)
 * - Chế độ Vô hạn thời gian (♾️ Đếm xuôi) + Tự chọn thời gian + Đồng hồ thời gian thực (🕒 Wall Clock)
 * - Chế độ Tutor Mode (Kiểm tra từng câu), Quick 20-Q, Đề chuẩn 28 câu & Cloud Leaderboard Realtime · Kimkenpkl
 */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const URLP = new URLSearchParams(location.search);
  const examId = URLP.get('exam');
  const urlMode = URLP.get('mode');

  /* CSP không cho handler nội tuyến; nút do JS sinh ra dùng data-ptw-action. */
  document.addEventListener('click', e => {
    const el = e.target.closest('[data-ptw-action]');
    if (!el) return;
    if (el.dataset.ptwAction === 'reload') location.reload();
    else if (el.dataset.ptwAction === 'print') window.print();
  });

  let CFG = null, EXAM = null, EXAM_REVISION = '', pendingFlush = null;
  let catalogFromCache = false;
  let attempt = null;      // {attemptId, name, class, sbd, code, mode, customDurMin, unlimitedTime, startTs, deadline, exitTab, exitFs, exitLog[], actions[], flags{}, shuffles{}, checked{}, strikes{}}
  let answers = {};        // key = canonicalIdx → giá trị
  let ORDER = [];          // displayK → canonicalIdx
  let cur = 0;             // vị trí hiển thị hiện tại
  let submitted = false;
  let timerId = null, wallClockId = null, camCheckId = null, mediaStream = null, busyModal = false, camLossNotified = false;
  let camRequestId = 0, camStarting = false, entering = false;
  let entryScheduleId = null;
  let hideTimer = false;
  let paletteFilterMode = 'all'; // 'all' | 'unanswered' | 'flagged'
  let selectedDurMin = 0;        // 0 = Vô hạn thời gian (mặc định cho Luyện đề cương)

  function modal(title, msg, actions) {
    if (busyModal) return;
    busyModal = true;
    const root = $('modalRoot');
    root.innerHTML = `<div class="modal-backdrop"><div class="modal">
      <h3 style="margin-top:0">${escapeHTML(title)}</h3>
      <div style="white-space:pre-line">${msg}</div>
      <div class="row" style="margin-top:16px;justify-content:flex-end" id="mActions"></div>
    </div></div>`;
    const act = $('mActions');
    actions.forEach(a => {
      const b = document.createElement('button');
      b.className = 'btn ' + (a.cls || '');
      b.textContent = a.label;
      b.onclick = () => { root.innerHTML = ''; busyModal = false; a.fn && a.fn(); };
      act.appendChild(b);
    });
  }

  function startWallClock() {
    function updateWall() {
      const nowStr = new Date(nowMs()).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      if ($('wallClockEl')) $('wallClockEl').textContent = nowStr;
      if ($('enterWallClock')) $('enterWallClock').textContent = '🕒 Giờ thực tế hiện tại: ' + nowStr;
    }
    updateWall();
    if (!wallClockId) wallClockId = setInterval(updateWall, 1000);
  }

  function bindThemeButtons() {
    ['btnThemeEnter', 'btnThemeExam'].forEach(id => {
      const el = $(id);
      if (!el) return;
      const sync = () => {
        const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
        el.textContent = id === 'btnThemeExam' ? (isDark ? '☀️' : '🌙') : (isDark ? '☀️ Chế độ Sáng' : '🌙 Chế độ Tối');
      };
      sync();
      el.onclick = () => { PTW.theme.toggle(); sync(); };
    });
  }

  async function boot() {
    startWallClock();
    bindThemeButtons();
    // Đồng bộ giờ máy chủ chạy song song; không chặn việc tải đề.
    const timeSync = syncServerTime(2500);

    try {
      CFG = await loadJSON('data/config.json');
    } catch (e) {
      // Lỗi cấu hình không được chặn vào thi.
      CFG = { classes: [], requireFullscreen: false, blockCopy: true };
    }

    try {
      EXAM = await loadJSON(`data/tests/${encodeURIComponent(examId)}.json`);
    } catch (e) {
      $('loading').innerHTML = `<div class="card banner-danger">Không tải được đề "${escapeHTML(String(examId))}".<br><small>${escapeHTML(e.message)}</small>
        <div class="row" style="margin-top:10px">
          <button class="btn btn-primary" data-ptw-action="reload">Thử lại</button>
          <a class="btn btn-ghost" href="index.html">← Về trang chủ</a>
        </div></div>`;
      return;
    }

    try {
      EXAM_REVISION = await PTW.sheet.revision(EXAM);
    } catch (e) {
      $('loading').innerHTML = `<div class="card banner-danger">Trình duyệt chưa hỗ trợ phần mã hóa cần thiết để vào thi.<br>
        <small>Em cập nhật Chrome/Safari rồi tải lại trang, hoặc dùng trình duyệt khác.</small>
        <div class="row" style="margin-top:10px">
          <button class="btn btn-primary" data-ptw-action="reload">Thử lại</button>
          <a class="btn btn-ghost" href="index.html">← Về trang chủ</a>
        </div></div>`;
      return;
    }

    // Chờ tối đa 1,5 giây; nếu mạng chậm thì để đồng bộ giờ chạy tiếp ở nền.
    await Promise.race([timeSync, new Promise(res => setTimeout(res, 1500))]);

    /* Đề đang bị ẩn khỏi thư viện (data/exams.json) thì chặn vào trực tiếp.
     * Giáo viên vẫn mở được bằng cách thêm ?all=1 vào URL. */
    try {
      const idx = await loadJSON('data/exams.json');
      const meta = (idx.exams || []).find(x => x.id === (EXAM.id || examId));
      if (meta) applyExamPolicy(meta);
      catalogFromCache = !!idx.__fromCache;
      if (URLP.get('all') !== '1') {
        if (meta && meta.hidden) {
          $('loading').innerHTML = `<div class="card">
            <h3 style="margin-top:0">Đề đang tạm ẩn</h3>
            <p class="hint">Đề này chưa mở cho học sinh. Vui lòng quay lại sau hoặc liên hệ giáo viên.</p>
            <a class="btn" href="index.html">← Về trang chủ</a></div>`;
          return;
        }
      }
    } catch (e) {
      if (EXAM.strictSchedule) {
        $('loading').innerHTML = `<div class="card banner-danger">Chưa kiểm tra được lịch thi do mạng yếu.<br>
          <small>Em bật 4G/5G hoặc đổi Wi-Fi rồi bấm Thử lại. Bài nháp vẫn được giữ trên máy.</small>
          <div class="row" style="margin-top:10px">
            <button class="btn btn-primary" data-ptw-action="reload">Thử lại</button>
            <a class="btn btn-ghost" href="index.html">← Về trang chủ</a>
          </div></div>`;
        return;
      }
      // Đề luyện không có lịch: vẫn cho vào, chỉ bỏ qua chính sách giao bài.
    }
    document.title = (EXAM.title || 'Phòng thi') + ' – Phòng Thi 24/7';
    renderEnter();
    if (catalogFromCache) {
      $('rulesBox').insertAdjacentHTML('afterbegin',
        '<p class="banner banner-warn">📶 Mạng đang yếu: em đang dùng lịch thi đã lưu trên máy. Nếu giờ khác thầy/cô thông báo, hãy tải lại khi có mạng.</p>');
    }
    flushPending();
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - serverTimeSyncedAt > 60000) syncServerTime();
    });
  }

  function syncDurPills(minVal) {
    selectedDurMin = minVal;
    document.querySelectorAll('#durPills .dur-pill').forEach(b => {
      const dm = b.dataset.min === 'default' ? (EXAM.durationMin || 90) : +b.dataset.min;
      b.classList.toggle('active', dm === minVal && (b.dataset.min !== 'default' || minVal === (EXAM.durationMin || 90)));
    });
  }

  function renderEnter() {
    $('loading').style.display = 'none';
    $('enterArea').style.display = '';
    $('examTitle').textContent = EXAM.title;
    $('examMeta').innerHTML = `
      <span class="badge">📚 ${escapeHTML(EXAM.subject || '')}</span>
      <span class="badge">🧮 ${EXAM.questions.length} câu</span>
      <span class="badge">⏱ Chuẩn: ${EXAM.durationMin} phút</span>
      ${EXAM.code ? `<span class="badge">🔑 Mã: <b>${escapeHTML(EXAM.code)}</b></span>` : ''}`;
    $('rulesBox').innerHTML = `
      <b>Hướng dẫn:</b> Điền đúng <b>Họ tên</b> và <b>Lớp</b> để ghi nhận kết quả lên <b>🏆 Bảng Xếp Hạng Trực Tuyến</b> (xếp hạng theo Điểm cao nhất → Thời gian nhanh nhất).
      Khi ôn đề cương dài, em có thể chọn <b>♾️ Vô hạn thời gian</b> và xem <b>🕒 Đồng hồ thời gian thực</b> ở góc trên để chủ động nghỉ ngơi.
      <br><b>⚠ Quy định giám sát:</b> rời tab dưới <b>${Math.round(exitGraceMs() / 1000)} giây</b> không bị tính; rời tab lâu hơn hoặc thoát toàn màn hình sẽ được ghi nhận và báo về thầy/cô. Mọi thao tác được lưu trong <b>Lịch sử thao tác</b> để em đối chiếu sau khi nộp.`;

    if ($('btnDurDefault')) {
      $('btnDurDefault').textContent = `⏱ Chuẩn của đề (${EXAM.durationMin || 90} phút)`;
    }

    // Lịch giao bài (openAt / closeAt / maxAttempts / hideKeyUntilClose)
    const S = examSchedule(EXAM);
    if (S.state !== 'always' || S.assigned) {
      const parts = [];
      if (S.open) parts.push('Mở: <b>' + fmtVNTime(S.open) + '</b>');
      if (S.close) parts.push('Đóng: <b>' + fmtVNTime(S.close) + '</b>');
      if (S.maxAttempts) parts.push('Số lượt nộp tối đa: <b>' + S.maxAttempts + '</b>');
      if (EXAM.hideKeyUntilClose) parts.push('Đáp án hiện sau giờ đóng đề');
      const cls = S.state === 'open' || S.state === 'always' ? 'banner-info' : 'banner-warn';
      const head = S.state === 'before' ? '⏳ Đề chưa mở.' : S.state === 'closed' ? (EXAM.strictSchedule ? '🔒 Đề đã đóng. Không thể bắt đầu hoặc tiếp tục bài ngoài lịch.' : '🔒 Đề đã đóng. Em vẫn xem lại / luyện được nhưng điểm không được ghi nhận.') : '📌 Bài được giao.';
      $('rulesBox').insertAdjacentHTML('afterbegin', `<div class="banner ${cls}" style="margin-bottom:8px"><span id="entryScheduleState">${head}</span> ${parts.join(' · ')}</div>`);
      if (S.state === 'before') { $('btnStart').disabled = true; $('btnStart').textContent = '⏳ Chưa đến giờ mở đề'; }
      if (S.assigned && S.state !== 'closed') {
        ['Practice', 'Quick20', 'Matrix'].forEach(k => { const el = $('lblMode' + k); if (el) el.style.display = 'none'; });
        const r = document.querySelector('input[name="examMode"][value="exam"]'); if (r) r.checked = true;
        const dp = $('durPills'); if (dp) dp.closest('section').style.display = 'none';
      }
    }
    if (EXAM.announcement) $('rulesBox').insertAdjacentHTML('afterbegin',
      `<p class="banner banner-info">${escapeHTML(EXAM.announcement)}</p>`);

    if (CFG.classes && CFG.classes.length) {
      $('classWrap').innerHTML = `<select id="inpClass">${CFG.classes.map(c => `<option>${escapeHTML(c)}</option>`).join('')}</select>`;
    }
    if (EXAM.hasPassword === false && EXAM.code && !$('inpCode').value) {
      $('inpCode').value = EXAM.code;
    }
    const savedProfile = PTW.ls.get('ptw_student_profile');
    if (savedProfile) {
      if (!$('inpName').value && savedProfile.name) $('inpName').value = savedProfile.name;
      if ($('inpClass') && !$('inpClass').value && savedProfile.class) $('inpClass').value = savedProfile.class;
      if (!$('inpSbd').value && savedProfile.sbd) $('inpSbd').value = savedProfile.sbd;
    }

    const p1Count = EXAM.questions.filter(q => q.part === 1).length;
    const p2Count = EXAM.questions.filter(q => q.part === 2).length;
    const p3Count = EXAM.questions.filter(q => q.part === 3).length;
    if ($('lblModeMatrix') && p1Count >= 18 && p2Count >= 4 && p3Count >= 6 && EXAM.questions.length > 35) {
      $('lblModeMatrix').style.display = '';
    }

    // Luyện thông minh / Ôn câu sai: chỉ hiện khi máy đã có dữ liệu tiến độ của đề này.
    const progSt = (window.PTWProgress && !S.assigned) ? PTWProgress.examStats(EXAM.id, EXAM.questions.length) : null;
    const hasProgress = !!(progSt && progSt.seen > 0);
    if ($('lblModeSmart')) $('lblModeSmart').style.display = hasProgress ? '' : 'none';
    if ($('lblModeWrong')) {
      if (progSt && progSt.wrong > 0) {
        $('lblModeWrong').style.display = '';
        const b = $('lblModeWrong').querySelector('b');
        if (b) b.textContent = `🔁 Ôn câu sai (${progSt.wrong} câu)`;
      } else {
        $('lblModeWrong').style.display = 'none';
      }
    }

    // Xử lý mode truyền từ URL (?mode=practice | exam | quick20 | smart | wrong)
    // Chỉ nhận mode đang hiển thị, tránh chọn ngầm một mode đã bị ẩn.
    const MODE_LABEL_ID = { practice: 'lblModePractice', exam: 'lblModeExam', quick20: 'lblModeQuick20', matrix: 'lblModeMatrix', smart: 'lblModeSmart', wrong: 'lblModeWrong' };
    const modeVisible = m => { const el = $(MODE_LABEL_ID[m]); return !!el && el.style.display !== 'none'; };
    if (urlMode && MODE_LABEL_ID[urlMode] && modeVisible(urlMode) && !(S.assigned && S.state !== 'closed')) {
      const r = document.querySelector(`input[name="examMode"][value="${urlMode}"]`);
      if (r) r.checked = true;
    }

    function updateModeHighlight() {
      const checkedVal = (document.querySelector('input[name="examMode"]:checked') || {}).value || 'exam';
      ['Practice', 'Exam', 'Quick20', 'Matrix', 'Smart', 'Wrong'].forEach(k => {
        const el = $('lblMode' + k);
        if (el) el.classList.toggle('active', checkedVal === k.toLowerCase());
      });
      if (checkedVal === 'practice' || checkedVal === 'smart' || checkedVal === 'wrong') syncDurPills(0);
      else if (checkedVal === 'quick20') syncDurPills(25);
      else if (checkedVal === 'matrix') syncDurPills(45);
      else syncDurPills(EXAM.durationMin || 90);
    }

    document.querySelectorAll('input[name="examMode"]').forEach(r => { r.onchange = updateModeHighlight; });
    document.querySelectorAll('#durPills .dur-pill').forEach(btn => {
      btn.onclick = () => {
        document.querySelectorAll('#durPills .dur-pill').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        selectedDurMin = btn.dataset.min === 'default' ? (EXAM.durationMin || 90) : +btn.dataset.min;
      };
    });
    updateModeHighlight();

    // Camera mặc định bật nhưng vẫn cho phép tắt; chỉ đồng bộ trạng thái hiển thị của nhãn.
    if ($('chkCamProctor')) {
      $('chkCamProctor').onchange = () => {
        if ($('lblCamProctor')) $('lblCamProctor').classList.toggle('active', $('chkCamProctor').checked);
      };
      if ($('lblCamProctor')) $('lblCamProctor').classList.toggle('active', $('chkCamProctor').checked);
    }

    // Palette filter buttons
    document.querySelectorAll('#paletteFilter .pf-btn').forEach(btn => {
      btn.onclick = () => {
        document.querySelectorAll('#paletteFilter .pf-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        paletteFilterMode = btn.dataset.pf || 'all';
        syncPalette();
      };
    });

    if ($('btnToggleTimer')) {
      $('btnToggleTimer').onclick = () => {
        hideTimer = !hideTimer;
        $('timerEl').style.opacity = hideTimer ? '0.18' : '1';
        $('btnToggleTimer').textContent = hideTimer ? '🙈' : '👁';
      };
    }

    $('btnStart').onclick = () => runExamEntry(() => startExam(null));
    if ($('btnCamToggle')) $('btnCamToggle').onclick = async () => {
      if (!attempt || submitted || camStarting) return;
      if (cameraIsLive()) {
        disableCameraProctor();
      } else if (!await startCameraProctor()) {
        camFallbackModal();
      }
    };

    const draft = PTW.ls.get('ptw_draft_' + EXAM.id);
    if (draft && draft.attempt && (!EXAM.contentVersion || draft.revision === EXAM_REVISION)) {
      const rb = $('resumeBox');
      rb.style.display = '';
      rb.innerHTML = `Phát hiện bài làm đang dở của <b>${escapeHTML(draft.attempt.name)}</b> (${Object.keys(draft.answers || {}).length}/${(draft.order || EXAM.questions).length} câu đã chọn).
        <div class="row" style="margin-top:8px">
          <button class="btn btn-primary" id="btnResume">▶ Tiếp tục bài đang làm dở</button>
          <button class="btn btn-ghost" id="btnDiscardDraft">Bỏ bài cũ, làm mới</button>
        </div>`;
      if ($('chkCamProctor') && draft.attempt.camRequested === false) {
        $('chkCamProctor').checked = false;
        $('lblCamProctor').classList.remove('active');
      }
      $('btnResume').onclick = () => runExamEntry(() => resumeDraft(draft));
      $('btnDiscardDraft').onclick = () => { PTW.ls.del('ptw_draft_' + EXAM.id); rb.style.display = 'none'; };
    }
    clearInterval(entryScheduleId);
    updateEntrySchedule();
    if (S.open || S.close) entryScheduleId = setInterval(updateEntrySchedule, 1000);
  }

  function updateEntrySchedule() {
    if (!$('enterArea') || $('enterArea').style.display === 'none') return;
    const S = examSchedule(EXAM);
    $('btnStart').disabled = entering || S.blocked;
    $('btnStart').textContent = S.state === 'before' ? '⏳ Chưa đến giờ mở đề'
      : S.blocked ? '🔒 Đã hết giờ làm bài' : 'Bắt đầu vào bài →';
    if ($('btnResume')) $('btnResume').disabled = entering || S.blocked;
    if ($('entryScheduleState')) $('entryScheduleState').textContent = S.state === 'before'
      ? '⏳ Đề chưa mở.' : S.blocked ? '🔒 Đề đã đóng. Không thể làm bài ngoài lịch.'
      : S.state === 'closed' ? '🔒 Đề đã đóng. Chỉ được xem lại / luyện, không ghi điểm.' : '📌 Đề đang mở.';
  }

  function scheduleBlocked(S) {
    if (!S.blocked) return false;
    modal(S.state === 'before' ? '⏳ Đề chưa mở' : '🔒 Đề đã đóng',
      `Đề chỉ mở từ <b>${fmtVNTime(S.open)}</b> đến <b>${fmtVNTime(S.close)}</b> (giờ Việt Nam). Không thể bắt đầu hoặc tiếp tục bài ngoài khoảng này.`,
      [{ label: 'Đã hiểu', cls: 'btn-primary' }]);
    updateEntrySchedule();
    return true;
  }

  function applyExamPolicy(meta) {
    // Chính sách giao bài ở danh mục, độc lập với hash nội dung dùng chấm phía server.
    // Đổi giờ thi không làm các bài hợp lệ bị server từ chối vì đổi revision.
    const keys = ['openAt', 'closeAt', 'strictSchedule', 'hideKeyUntilClose', 'maxAttempts', 'announcement', 'durationMin'];
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(meta, key)) EXAM[key] = meta[key];
    }
  }

  async function refreshExamPolicy() {
    try {
      const index = await loadJSON('data/exams.json');
      const meta = (index.exams || []).find(x => x.id === EXAM.id);
      if (!meta) {
        if (!EXAM.strictSchedule) return true;
        throw new Error('Không có lịch đề');
      }
      applyExamPolicy(meta);
      updateEntrySchedule();
      return true;
    } catch (e) {
      if (!EXAM.strictSchedule) return true;
      modal('Chưa kiểm tra được lịch thi',
        'Mạng đang yếu nên chưa đối chiếu được giờ mở/đóng đề. Em bật 4G/5G hoặc đổi Wi-Fi rồi thử lại; bài nháp vẫn được giữ trên máy.',
        [
          { label: 'Thử lại', cls: 'btn-primary', fn: () => location.reload() },
          { label: 'Đã hiểu', cls: 'btn-ghost' }
        ]);
      return false;
    }
  }

  async function runExamEntry(action) {
    if (entering) return;
    entering = true;
    const buttons = ['btnStart', 'btnResume', 'btnDiscardDraft'].map($).filter(Boolean);
    const disabled = buttons.map(b => b.disabled);
    buttons.forEach(b => { b.disabled = true; });
    try { await action(); }
    finally {
      entering = false;
      buttons.forEach((b, i) => { b.disabled = disabled[i]; });
      updateEntrySchedule();
    }
  }

  function camFallbackModal() {
    if (submitted || !attempt) return;
    modal('📷 Không mở được camera',
      'Camera giám sát chưa bật được (có thể do chưa cấp quyền hoặc thiết bị không có camera).\n\n'
      + 'Em vẫn có thể làm bài bình thường, nhưng bài nộp sẽ được ghi nhận <b>không có camera giám sát</b>.\n\n'
      + 'Nếu muốn bật: bấm <b>Thử lại</b> rồi chọn <b>Cho phép</b> khi trình duyệt hỏi quyền camera.',
      [
        { label: '📷 Thử lại', cls: 'btn-primary', fn: async () => { if (!await startCameraProctor()) camFallbackModal(); } },
        { label: 'Vẫn làm bài', cls: 'btn-ghost', fn: disableCameraProctor }
      ]);
  }

  /* Thông báo camera không chặn bài: hiện banner trong phòng thi thay vì modal. */
  function showCameraNotice() {
    const el = $('camNotice');
    if (!el || !attempt) return;
    el.style.display = '';
    el.innerHTML = '📷 <b>Camera chưa bật được.</b> Em vẫn làm và nộp bài bình thường. '
      + '<button type="button" class="btn btn-ghost" id="btnCamRetry" style="padding:4px 10px;font-size:13px">Thử lại</button> '
      + '<button type="button" class="btn btn-ghost" id="btnCamDismiss" style="padding:4px 10px;font-size:13px">Ẩn</button>';
    if ($('btnCamRetry')) $('btnCamRetry').onclick = async () => {
      if (await startCameraProctor()) hideCameraNotice(); else showCameraNotice();
    };
    if ($('btnCamDismiss')) $('btnCamDismiss').onclick = hideCameraNotice;
  }
  function hideCameraNotice() {
    const el = $('camNotice');
    if (el) { el.style.display = 'none'; el.innerHTML = ''; }
  }

  function cameraIsLive() {
    return !!(mediaStream && mediaStream.getVideoTracks().some(t => t.readyState === 'live' && t.enabled && !t.muted));
  }

  function syncCameraControls() {
    const live = cameraIsLive();
    const btn = $('btnCamToggle');
    if (btn) {
      btn.disabled = camStarting;
      btn.textContent = camStarting ? '📷 Đang mở…' : live ? '📷 Tắt camera' : '📷 Bật camera';
      btn.setAttribute('aria-pressed', String(live));
    }
    if (attempt && $('chkCamProctor')) {
      $('chkCamProctor').checked = !!attempt.camRequested;
      $('lblCamProctor').classList.toggle('active', !!attempt.camRequested);
    }
  }

  function disableCameraProctor() {
    if (!attempt || submitted) return;
    attempt.camRequested = false;
    attempt.camVerified = false;
    stopCameraProctor();
    saveDraft();
  }

  async function startCameraProctor() {
    const pip = $('proctorPip'), video = $('proctorVideo'), txt = $('proctorStatusTxt');
    if (!attempt || submitted) return false;
    stopCameraProctor();
    attempt.camRequested = true;
    attempt.camVerified = false;
    if (!pip || !video || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return false;
    const requestId = camRequestId, currentAttempt = attempt;
    camStarting = true;
    syncCameraControls();

    // Gắn luồng camera vào khung xem trước; trả về false nếu request đã cũ hoặc bài đã nộp.
    async function attach(stream) {
      if (requestId !== camRequestId || submitted || attempt !== currentAttempt) {
        stream.getTracks().forEach(t => t.stop());
        return false;
      }
      mediaStream = stream;
      video.srcObject = mediaStream;
      await video.play();
      if (requestId !== camRequestId || submitted || attempt !== currentAttempt) return false;
      pip.style.display = 'block';
      hideCameraNotice();
      pip.classList.remove('warn');
      txt.textContent = 'CAM ĐANG BẬT';
      attempt.camVerified = true;
      if (typeof attempt.camWarns !== 'number') attempt.camWarns = 0;
      camLossNotified = false;

      const canvas = document.createElement('canvas');
      canvas.width = 48; canvas.height = 36;
      const ctx = canvas.getContext('2d');

      clearInterval(camCheckId);
      camCheckId = setInterval(() => {
        if (submitted || !attempt || !mediaStream) return;
        const tracks = mediaStream.getVideoTracks();
        if (!tracks.length || tracks[0].readyState === 'ended' || !tracks[0].enabled || tracks[0].muted) {
          if (attempt.camVerified) attempt.camWarns = (attempt.camWarns || 0) + 1;
          attempt.camVerified = false;
          pip.classList.add('warn');
          txt.textContent = 'MẤT CAM!';
          syncCameraControls();
          saveDraft();
          if (!camLossNotified) {
            camLossNotified = true;
            logAction('camOff', 'Camera bị ngắt trong khi làm bài');
            modal('📷 Camera đã bị tắt',
              'Camera không còn hoạt động. Em có thể bật lại hoặc tiếp tục không dùng camera; vẫn được làm và nộp bài bình thường. Trạng thái camera được ghi cùng kết quả.',
              [
                { label: '📷 Bật lại camera', cls: 'btn-primary', fn: async () => { if (!await startCameraProctor()) camFallbackModal(); } },
                { label: 'Tiếp tục không camera', cls: 'btn-ghost', fn: disableCameraProctor }
              ]);
          }
          return;
        }
        try {
          if (video.readyState < 2 || !ctx) return;
          ctx.drawImage(video, 0, 0, 48, 36);
          const data = ctx.getImageData(0, 0, 48, 36).data;
          let sum = 0;
          for (let i = 0; i < data.length; i += 16) {
            sum += (data[i] + data[i + 1] + data[i + 2]) / 3;
          }
          const avgBrightness = sum / (data.length / 16);
          // Khung hình quá tối không đủ để kết luận che camera hay gian lận.
          if (avgBrightness < 12) {
            if (attempt.camVerified) attempt.camWarns = (attempt.camWarns || 0) + 1;
            attempt.camVerified = false;
            pip.classList.add('warn');
            txt.textContent = 'CAM THIẾU SÁNG';
          } else {
            attempt.camVerified = true;
            pip.classList.remove('warn');
            txt.textContent = 'CAM ĐANG BẬT';
          }
          saveDraft();
        } catch (e) {}
      }, 4000);
      return true;
    }

    try {
      const pending = navigator.mediaDevices.getUserMedia({ video: { width: 320, height: 240, facingMode: 'user' }, audio: false });
      // Không chờ quá 8 giây: quyền camera treo không được giữ học sinh ngoài phòng thi.
      const stream = await Promise.race([
        pending,
        new Promise(resolve => setTimeout(() => resolve(null), 8000))
      ]);
      if (!stream) {
        // Camera đến muộn vẫn nhận nếu bài chưa nộp; nếu không thì tắt luồng.
        pending.then(async late => {
          if (await attach(late)) {
            attempt.camPending = false;
            syncCameraControls();
            saveDraft();
          }
        }).catch(() => {});
        return false;
      }
      return await attach(stream);
    } catch (err) {
      if (requestId === camRequestId) {
        if (attempt) attempt.camVerified = false;
        camStarting = false;
        stopCameraProctor();
      }
      return false;
    } finally {
      if (requestId === camRequestId) {
        camStarting = false;
        syncCameraControls();
        saveDraft();
      }
    }
  }

  function stopCameraProctor() {
    camRequestId++;
    camStarting = false;
    clearInterval(camCheckId);
    camCheckId = null;
    if (mediaStream) {
      mediaStream.getTracks().forEach(t => t.stop());
      mediaStream = null;
    }
    if ($('proctorVideo')) $('proctorVideo').srcObject = null;
    if ($('proctorPip')) $('proctorPip').style.display = 'none';
    syncCameraControls();
  }

  function showEntryError(msg) {
    const err = $('enterErr');
    if (!err) return;
    err.textContent = msg;
    try { err.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {}
  }

  async function startExam(customOrderSubset) {
    if (!await refreshExamPolicy()) return;
    if (scheduleBlocked(examSchedule(EXAM))) return;
    const name = ($('inpName').value || '').normalize('NFC').trim();
    const clazz = ($('inpClass').value || '').normalize('NFC').trim();
    const sbd = ($('inpSbd').value || '').normalize('NFC').trim();
    const code = ($('inpCode').value || '').trim().replace(/\s+/g, '').toUpperCase();
    if (!name) { showEntryError('⚠ Chưa điền họ tên.'); return; }
    // Đếm chữ cái không dùng \p{L}: máy Android/WebView cũ không hiểu cú pháp này
    // sẽ làm hỏng cả tệp JS và không vào được phòng thi.
    const letterCount = Array.from(name).filter(ch => ch.toLowerCase() !== ch.toUpperCase()).length;
    if (letterCount < 2 || name.length > 60) { showEntryError('⚠ Họ tên phải có ít nhất 2 chữ cái và không quá 60 ký tự.'); return; }
    if (!clazz) { showEntryError('⚠ Chưa điền lớp.'); return; }
    const classOk = Array.from(clazz).some(ch => ch.toLowerCase() !== ch.toUpperCase() || /[0-9]/.test(ch));
    if (!classOk || clazz.length > 20) { showEntryError('⚠ Lớp phải có chữ hoặc số (VD: 12A1), không quá 20 ký tự.'); return; }
    if ((EXAM.code || '').toUpperCase() && code !== String(EXAM.code).toUpperCase()) {
      showEntryError('⚠ Mã phòng thi chưa đúng. Mã đề này là: ' + EXAM.code); return;
    }
    $('enterErr').textContent = '';
    PTW.ls.set('ptw_student_profile', { name, class: clazz, sbd });

    const S = examSchedule(EXAM);
    if (scheduleBlocked(S)) return;
    const review = S.state === 'closed';
    if (S.maxAttempts && !review) {
      const used = countLocalAttempts(EXAM.id, name, clazz, S.open);
      if (used >= S.maxAttempts) {
        modal('🚫 Đã hết lượt làm bài', `Em đã nộp ${used}/${S.maxAttempts} lượt cho đề này trên máy này. Nếu cần làm lại, hãy báo thầy/cô.`, [{ label: 'Đã hiểu', cls: 'btn-primary' }]);
        return;
      }
    }
    const lockExam = S.assigned && !review;

    const modeRadio = document.querySelector('input[name="examMode"]:checked');
    const rawMode = lockExam ? 'exam' : ((EXAM.showAnswersAfterSubmit && !S.keyHidden && modeRadio) ? modeRadio.value : 'exam');
    let subset = lockExam ? null : customOrderSubset;

    if (!subset && rawMode === 'quick20') {
      const seedFn = mulberry32(hashStr(EXAM.id + '|q20|' + nowMs()));
      const allIdx = Array.from({ length: EXAM.questions.length }, (_, i) => i);
      subset = shuffled(allIdx, seedFn).slice(0, Math.min(20, allIdx.length)).sort((a, b) => (EXAM.questions[a].part - EXAM.questions[b].part) || (a - b));
    } else if (!subset && rawMode === 'matrix' && window.PTWExport && window.PTWExport.drawSmartSubset) {
      subset = window.PTWExport.drawSmartSubset(EXAM);
    } else if (!subset && rawMode === 'smart') {
      subset = (window.PTWProgress && PTWProgress.smartSubset(EXAM, 20)) || null;
    } else if (!subset && rawMode === 'wrong') {
      subset = (window.PTWProgress && PTWProgress.wrongSubset(EXAM)) || [];
      if (!subset.length) {
        modal('🎉 Không còn câu sai', 'Máy này chưa ghi nhận câu nào em làm sai ở đề này. Hãy luyện đề trước rồi quay lại nhé.', [{ label: 'Đã hiểu', cls: 'btn-primary' }]);
        return;
      }
    }

    const mode = (rawMode === 'quick20' || rawMode === 'matrix' || rawMode === 'smart' || rawMode === 'wrong') ? 'practice' : rawMode;
    const durMin = lockExam ? (EXAM.durationMin || 45) : selectedDurMin;
    const unlimitedTime = durMin <= 0;
    let deadline = unlimitedTime ? (nowMs() + 24 * 3600 * 1000) : (nowMs() + durMin * 60000);
    if (S.close && !review) deadline = Math.min(deadline, S.close);

    attempt = {
      attemptId: PTW.uuid(), name, class: clazz, sbd, code, mode, rawMode,
      customDurMin: durMin, unlimitedTime: unlimitedTime && !(S.close && !review),
      startTs: nowMs(),
      deadline,
      review,
      exitTab: 0, exitFs: 0, exitLog: [], actions: [], _hiddenAt: 0, _fsActive: false,
      flags: {}, checked: {}, strikes: {}, restReminded45: false,
      camRequested: !!($('chkCamProctor') && $('chkCamProctor').checked), camVerified: false, camWarns: 0
    };
    attempt.shuffles = buildShuffles(subset);
    answers = {}; cur = 0; submitted = false;
    logAction('start', 'Bắt đầu làm bài · ' + (attempt.review ? 'xem lại' : mode + ' · ' + (attempt.unlimitedTime ? 'không giới hạn' : durMin + ' phút')));

    if (examSchedule(EXAM).blocked) {
      stopCameraProctor();
      attempt = null;
      scheduleBlocked(examSchedule(EXAM));
      return;
    }
    // Đồng hồ làm bài chạy ngay; camera không được giữ học sinh ngoài phòng thi.
    attempt.startTs = nowMs();
    attempt.deadline = attempt.startTs + (unlimitedTime ? 24 * 3600 * 1000 : durMin * 60000);
    if (S.close && !review) attempt.deadline = Math.min(attempt.deadline, S.close);
    attempt.camPending = !!attempt.camRequested;

    if (CFG.blockCopy !== false) installCopyBlock();
    installCheaters();
    if (CFG.requireFullscreen && mode === 'exam') tryFullscreen();

    $('resultArea').style.display = 'none';
    $('enterArea').style.display = 'none';
    clearInterval(entryScheduleId);
    $('examArea').style.display = '';
    document.body.classList.add('exam-active');
    window.scrollTo(0, 0);
    const modeTag = unlimitedTime ? ' · [♾️ Vô hạn thời gian]' : ` · [${durMin} phút]`;
    $('miniTitle').textContent = EXAM.title + modeTag;
    $('miniStudent').textContent = `${name} · Lớp ${clazz}`;
    const hc = $('headCode');
    if (hc) hc.textContent = EXAM.code ? `🔑 Mã: ${escapeHTML(EXAM.code)}` : '';
    buildPalette(); renderQuestion(); saveDraft();
    clearInterval(timerId);
    timerId = setInterval(tick, 1000); tick();
    // Camera chạy nền sau khi phòng thi đã mở; không chặn câu hỏi hay đồng hồ.
    if (attempt.camRequested) {
      const currentAttempt = attempt;
      startCameraProctor().then(ok => {
        if (attempt !== currentAttempt) return;
        currentAttempt.camPending = false;
        if (ok) hideCameraNotice();
        else if (!submitted) showCameraNotice();
        saveDraft();
      });
    } else {
      stopCameraProctor();
    }
  }

  function buildShuffles(customOrderSubset) {
    const seedFn = mulberry32(hashStr(EXAM.id + '|' + attempt.attemptId));
    const baseIdx = Array.isArray(customOrderSubset) && customOrderSubset.length
      ? customOrderSubset.slice()
      : Array.from({ length: EXAM.questions.length }, (_, i) => i);

    if (EXAM.shuffleQuestions && !customOrderSubset) {
      const partOrder = [];
      const groups = {};
      baseIdx.forEach(i => {
        const p = EXAM.questions[i].part || 1;
        if (!groups[p]) { groups[p] = []; partOrder.push(p); }
        groups[p].push(i);
      });
      ORDER = [];
      partOrder.forEach(p => { ORDER.push(...shuffledGroups(groups[p], seedFn, i => EXAM.questions[i].group || '')); });
    } else {
      ORDER = baseIdx;
    }
    const optMaps = [];
    ORDER.forEach(ci => {
      let map = [0, 1, 2, 3].map(i => i);
      if (EXAM.shuffleOptions && EXAM.questions[ci].part === 1) map = shuffledFixed(4, EXAM.questions[ci].fixedOptions, seedFn);
      optMaps.push(map);
    });
    return { optMaps };
  }

  let paletteBtns = [];
  const LETTERS = ['A', 'B', 'C', 'D', 'E'];
  function buildPalette() {
    const p = $('palette'); p.innerHTML = '';
    paletteBtns = [];
    const frag = document.createDocumentFragment();
    ORDER.forEach((ci, k) => {
      const b = document.createElement('button');
      b.textContent = (k + 1);
      b.title = 'Câu ' + (k + 1);
      b.dataset.k = k;
      b.onclick = () => { cur = k; renderQuestion(); window.scrollTo({ top: 0, behavior: 'smooth' }); };
      frag.appendChild(b);
      paletteBtns.push(b);
    });
    p.appendChild(frag);
    syncPalette();
  }

  function syncPalette() {
    let nAns = 0, nFlag = 0;
    ORDER.forEach(ci => {
      if (isAnswered(ci)) nAns++;
      if (attempt && attempt.flags && attempt.flags[ci]) nFlag++;
    });
    const total = ORDER.length || 1;
    const pct = Math.round((nAns / total) * 100);
    if ($('topProgBar')) $('topProgBar').style.width = pct + '%';
    if ($('progTextBadge')) $('progTextBadge').textContent = `${nAns} / ${ORDER.length} (${pct}%)`;
    if ($('stAnswered')) $('stAnswered').textContent = nAns;
    if ($('stUnanswered')) $('stUnanswered').textContent = ORDER.length - nAns;
    if ($('stFlagged')) $('stFlagged').textContent = nFlag;

    for (let k = 0; k < paletteBtns.length; k++) {
      const b = paletteBtns[k];
      const ci = ORDER[k];
      const ans = isAnswered(ci);
      const flg = !!(attempt.flags && attempt.flags[ci]);
      b.classList.toggle('current', k === cur);
      b.classList.toggle('answered', ans);
      b.classList.toggle('flagged', flg);
      if (attempt.checked && attempt.checked[ci]) {
        const r = gradeQuestion(EXAM, EXAM.questions[ci], answers[ci]);
        b.style.borderColor = r.correct ? '#10B981' : '#F43F5E';
      }
      let show = true;
      if (paletteFilterMode === 'unanswered') show = !ans;
      else if (paletteFilterMode === 'flagged') show = flg;
      b.style.display = show ? '' : 'none';
    }

    const curFlagged = !!(attempt && attempt.flags && attempt.flags[ORDER[cur]]);
    $('btnFlag').textContent = curFlagged ? '⚑ Bỏ đánh dấu' : '⚑ Đánh dấu xem lại';
    if ($('btnCheckNow')) {
      $('btnCheckNow').style.display = (attempt && attempt.mode === 'practice' && EXAM.showAnswersAfterSubmit) ? '' : 'none';
    }
  }

  function isAnswered(ci) {
    const q = EXAM.questions[ci], a = answers[ci];
    if (a == null) return false;
    if (q.part === 2) return Array.isArray(a) && a.some(v => v === true || v === false);
    return true;
  }

  function renderInstantFeedback(ci) {
    const box = $('instantCheckBox');
    if (!box) return;
    if (!attempt || attempt.mode !== 'practice' || !attempt.checked || !attempt.checked[ci]) {
      box.innerHTML = '';
      return;
    }
    const q = EXAM.questions[ci];
    const r = gradeQuestion(EXAM, q, answers[ci]);
    let keyHtml = '';
    if (q.part === 1) {
      const map = attempt.shuffles.optMaps[cur];
      const dispIdx = map.indexOf(q.answerIndex);
      const dispLet = dispIdx >= 0 ? LETTERS[dispIdx] : LETTERS[q.answerIndex];
      keyHtml = `Đáp án đúng: <b>${dispLet}. ${sanitizeHTML(q.options[q.answerIndex])}</b>`;
    } else if (q.part === 2) {
      const al = ['a', 'b', 'c', 'd'];
      keyHtml = 'Đáp án đúng: ' + (q.statements || []).map((st, i) => `<b>${al[i]}) ${st.answer ? 'Đúng' : 'Sai'}</b>`).join(' · ');
    } else {
      keyHtml = `Đáp số đúng: <b>${escapeHTML(String(q.answer))}${q.unit ? ' ' + escapeHTML(q.unit) : ''}</b>`;
    }
    box.innerHTML = `<div class="banner ${r.correct ? 'banner-info' : 'banner-danger'}" style="margin-top:10px">
      <div>${r.correct ? '✅ <b>CHÍNH XÁC!</b> (+' + fmtScore(r.got) + ' đ)' : '❌ <b>CHƯA ĐÚNG</b> (' + fmtScore(r.got) + '/' + fmtScore(r.max) + ' đ)'}</div>
      <div style="margin-top:4px">${keyHtml}</div>
      ${q.explain ? `<div style="margin-top:6px">💡 ${sanitizeHTML(q.explain)}</div>` : ''}
    </div>`;
  }

  function renderQuestion() {
    const ci = ORDER[cur], q = EXAM.questions[ci];
    const view = $('qView');
    const parts = EXAM.parts || [];
    const partMeta = parts.find(x => x.part === q.part);
    const partLabel = partMeta ? partMeta.label : ('PHẦN ' + q.part);
    const isFlag = !!(attempt.flags && attempt.flags[ci]);

    const qToolbar = `
      <div class="q-toolbar">
        <div class="row" style="gap:8px">
          <span class="q-num-pill">Câu ${cur + 1} / ${ORDER.length}</span>
          <span class="badge">${sanitizeHTML(partLabel)}</span>
          ${isFlag ? '<span class="badge" style="background:var(--warn-soft);color:var(--warn);border-color:var(--warn-border)">⚑ Đã đánh dấu</span>' : ''}
        </div>
        <span class="hint" style="font-size:12px">${q.part === 1 ? 'Chọn 1 đáp án đúng (Bấm ✂ để gạch loại trừ)' : (q.part === 2 ? 'Chọn Đúng (Đ) hoặc Sai (S) cho từng ý a, b, c, d' : 'Điền kết quả số vào ô trống')}</span>
      </div>`;

    const grpBlock = q.groupContent ? `<div class="grp-content">${stemHTML(q.groupContent)}</div>` : '';
    const stem = `${grpBlock}<div class="question">${sanitizeHTML(q.content || '')}</div>${qImg(q)}`;
    let body = '';
    if (q.part === 1) {
      const map = attempt.shuffles.optMaps[cur];
      const strikeMap = (attempt.strikes && attempt.strikes[ci]) || {};
      body = map.map((canon, di) => {
        const isElim = !!strikeMap[canon];
        return `
        <div class="option-wrap">
          <div class="option ${answers[ci] === canon ? 'selected' : ''} ${isElim ? 'eliminated' : ''}" data-di="${di}">
            <b>${LETTERS[di]}</b> <span>${sanitizeHTML(q.options[canon])}</span>
          </div>
          <button type="button" class="strike-btn ${isElim ? 'active' : ''}" data-strike="${canon}" title="Gạch loại trừ phương án nhiễu này">✂</button>
        </div>`;
      }).join('');
      body = `${qToolbar}${stem}${body}`;
    } else if (q.part === 2) {
      const al = ['a', 'b', 'c', 'd'];
      body = q.statements.map((st, i) => `
        <div class="tfrow">
          <b>${al[i]})</b>
          <span style="flex:1">${sanitizeHTML(st.text)}</span>
          <button class="tfbtn ${answers[ci]?.[i] === true ? 'sel-true' : ''}" data-si="${i}" data-v="1">Đ</button>
          <button class="tfbtn ${answers[ci]?.[i] === false ? 'sel-false' : ''}" data-si="${i}" data-v="0">S</button>
        </div>`).join('');
      body = `${qToolbar}${stem}${body}`;
    } else {
      body = `
        ${qToolbar}${stem}
        <div class="row" style="margin-top:12px">
          <input class="short-input" type="text" id="shortInp" inputmode="decimal" placeholder="Nhập đáp số..."
                 value="${answers[ci] != null ? escapeHTML(String(answers[ci])) : ''}">
          ${q.unit ? `<span class="hint">${escapeHTML(q.unit)}</span>` : ''}
        </div>`;
    }
    view.classList.remove('frame-shift');
    void view.offsetWidth;
    view.style.animation = 'none';
    requestAnimationFrame(() => { view.style.animation = ''; });
    view.innerHTML = body;
    renderInstantFeedback(ci);

    if (q.part === 1) {
      view.querySelectorAll('.option').forEach(el => el.onclick = () => {
        const canon = attempt.shuffles.optMaps[cur][+el.dataset.di];
        answers[ci] = canon; renderQuestion(); saveDraft();
      });
      view.querySelectorAll('.strike-btn').forEach(btn => btn.onclick = e => {
        e.stopPropagation();
        const canon = +btn.dataset.strike;
        if (!attempt.strikes) attempt.strikes = {};
        if (!attempt.strikes[ci]) attempt.strikes[ci] = {};
        attempt.strikes[ci][canon] = !attempt.strikes[ci][canon];
        renderQuestion(); saveDraft();
      });
    }
    if (q.part === 2) view.querySelectorAll('.tfbtn').forEach(el => el.onclick = () => {
      const i = +el.dataset.si, v = el.dataset.v === '1';
      const arr = Array.isArray(answers[ci]) ? answers[ci].slice() : [null, null, null, null].map(x => x);
      arr[i] = (arr[i] === v ? null : v);
      answers[ci] = arr; renderQuestion(); saveDraft();
    });
    if (q.part === 3) $('shortInp').oninput = e => { answers[ci] = e.target.value.trim() || null; syncPalette(); saveDraftThrottled(); };
    $('btnPrev').disabled = cur === 0;
    $('btnNext').textContent = cur === ORDER.length - 1 ? '🏁 Kiểm tra & Nộp bài' : 'Câu tiếp theo →';
    syncPalette();
  }
  function qImg(q) {
    if (!q || !q.image) return '';
    const w = Number(q.imageWidth), h = Number(q.imageHeight);
    const size = Number.isInteger(w) && Number.isInteger(h) &&
      w > 0 && h > 0 && w <= 10000 && h <= 10000
      ? ` width="${w}" height="${h}"` : '';
    return `<img class="qimg" src="${escapeHTML(q.image)}" alt="${escapeHTML(q.imageAlt || 'Hình câu hỏi')}"${size}>`;
  }

  function tick() {
    if (!attempt) return;
    const schedule = examSchedule(EXAM);
    // Không đá học sinh ra giữa bài vì đồng hồ máy nhảy; chỉ chặn ở cổng vào.
    if (!attempt.review && schedule.close && nowMs() >= schedule.close) {
      finishExam('closed');
      return;
    }
    const elapsedSec = Math.max(0, Math.round((nowMs() - (attempt.startTs || nowMs())) / 1000));
    const t = $('timerEl');

    if (attempt.unlimitedTime) {
      t.textContent = '♾️ ' + fmtClock(elapsedSec);
      t.classList.remove('low');
      // Nhắc nhở nghỉ ngơi nhẹ nhàng sau 45 phút học liên tục
      if (elapsedSec >= 2700 && !attempt.restReminded45) {
        attempt.restReminded45 = true;
        modal('☕ Nghỉ ngơi 2 phút nhé!', 'Em đã tập trung ôn đề liên tục được 45 phút rồi. Hãy nhìn xa 20 giây hoặc uống ngụm nước trước khi làm tiếp nhé!', [{ label: 'Tiếp tục ôn tập', cls: 'btn-primary' }]);
      }
      return;
    }

    const left = Math.max(0, Math.round((attempt.deadline - nowMs()) / 1000));
    t.textContent = '⏱ ' + fmtClock(left);
    t.classList.toggle('low', left < 300);
    if (left === 0) { const c = examSchedule(EXAM).close; finishExam(c && attempt.deadline >= c && !attempt.review ? 'closed' : 'timeup'); return; }
    if ((left === 300 || left === 60) && attempt.mode === 'exam') {
      modal('⏰ Còn ' + (left === 300 ? '5 phút' : '60 giây') + '!', 'Em kiểm tra lại các câu và chuẩn bị nộp bài nhé.', [{ label: 'Đã hiểu', cls: 'btn-primary' }]);
    }
  }

  function installCopyBlock() {
    PTW.protectContent();
  }

  /* Chống gian lận công bằng (học hỏi iExam: rời tab dưới ngưỡng ân hạn không tính vi phạm). */
  function exitGraceMs() {
    const n = Number(CFG && CFG.exitGraceMs);
    return Number.isFinite(n) && n >= 0 ? n : 3000;
  }
  function logAction(type, detail) {
    if (!attempt) return;
    if (!Array.isArray(attempt.actions)) attempt.actions = [];
    attempt.actions.push({ t: Date.now(), type: type, detail: detail || '' });
    if (attempt.actions.length > 200) attempt.actions.splice(0, attempt.actions.length - 200);
  }
  let hiddenTimer = null;
  function paintExitBadge() {
    const el = $('exitBadge');
    if (!el || !attempt) return;
    const parts = [];
    if (attempt.exitTab) parts.push('rời tab ×' + attempt.exitTab);
    if (attempt.exitFs) parts.push('thoát FS ×' + attempt.exitFs);
    el.textContent = parts.length ? '🚩 ' + parts.join(' · ') : '';
  }
  function recordExitTab() {
    if (!attempt || submitted || attempt.camPending) return;
    attempt.exitTab++;
    attempt.exitLog.push(new Date().toISOString());
    logAction('exitTab', 'Rời tab quá ' + Math.round(exitGraceMs() / 1000) + 's');
    paintExitBadge();
    saveDraft();
  }
  let cheatersInstalled = false;
  function installCheaters() {
    if (cheatersInstalled) return;
    cheatersInstalled = true;
    document.addEventListener('visibilitychange', () => {
      if (!attempt || submitted || attempt.camPending) return;
      if (document.hidden) {
        attempt._hiddenAt = Date.now();
        clearTimeout(hiddenTimer);
        // Chỉ tính vi phạm nếu rời tab quá ngưỡng ân hạn (mặc định 3s).
        hiddenTimer = setTimeout(() => { if (document.hidden) recordExitTab(); }, exitGraceMs());
      } else {
        clearTimeout(hiddenTimer);
        if (attempt._hiddenAt) {
          const away = Date.now() - attempt._hiddenAt;
          if (away < exitGraceMs()) logAction('exitShort', 'Rời tab ' + (away / 1000).toFixed(1) + 's (không tính)');
          else logAction('exitBack', 'Quay lại sau ' + (away / 1000).toFixed(1) + 's');
          attempt._hiddenAt = 0;
        }
      }
    });
    document.addEventListener('fullscreenchange', () => {
      if (!attempt || submitted || attempt.mode !== 'exam') return;
      if (document.fullscreenElement) { attempt._fsActive = true; return; }
      if (attempt._fsActive) {
        attempt._fsActive = false;
        attempt.exitFs++;
        logAction('exitFs', 'Thoát toàn màn hình');
        paintExitBadge();
        saveDraft();
      }
    });
    document.addEventListener('keydown', e => {
      const k = e.key.toLowerCase();
      const blocked = (e.ctrlKey && e.shiftKey && 'ijcx'.includes(k)) || e.key === 'F12' || (e.ctrlKey && k === 'p' && !submitted);
      if (blocked && attempt && attempt.mode === 'exam') { e.preventDefault(); return; }
      if (!$('examArea').style.display || $('examArea').style.display === 'none') return;
      const inInput = document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName);
      if (e.key === 'ArrowRight' && !inInput && cur < ORDER.length - 1) { cur++; renderQuestion(); }
      if (e.key === 'ArrowLeft' && !inInput && cur > 0) { cur--; renderQuestion(); }
      if (inInput || !attempt || e.ctrlKey || e.metaKey || e.altKey) return;
      if (k === 'f') { attempt.flags[ORDER[cur]] = !attempt.flags[ORDER[cur]]; syncPalette(); saveDraft(); }
      const q = EXAM.questions[ORDER[cur]];
      if (q && q.part === 1) {
        let di = -1;
        if ('1234'.includes(e.key)) di = +e.key - 1;
        else if ('abcd'.includes(k)) di = k.charCodeAt(0) - 97;
        if (di >= 0 && di < 4) {
          answers[ORDER[cur]] = attempt.shuffles.optMaps[cur][di];
          renderQuestion(); saveDraft();
        }
      }
    });
    window.addEventListener('blur', () => {
      if (!submitted && attempt && $('examArea').style.display !== 'none') {
        document.body.classList.add('window-blurred');
      }
    });
    window.addEventListener('focus', () => {
      document.body.classList.remove('window-blurred');
    });
    window.addEventListener('beforeunload', e => {
      if (!submitted && attempt) { e.preventDefault(); e.returnValue = ''; return ''; }
    });
  }
  function tryFullscreen() {
    const el = document.documentElement;
    (el.requestFullscreen || el.webkitRequestFullscreen || (() => {})).call(el).catch?.(() => {});
  }

  $('btnPrev').onclick = () => { if (cur > 0) { cur--; renderQuestion(); window.scrollTo({ top: 0, behavior: 'smooth' }); } };
  $('btnNext').onclick = () => {
    if (cur < ORDER.length - 1) { cur++; renderQuestion(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    else { const k = ORDER.findIndex(ci => !isAnswered(ci)); if (k >= 0) { cur = k; renderQuestion(); } else askSubmitTotal(); }
  };
  $('btnFlag').onclick = () => { attempt.flags[ORDER[cur]] = !attempt.flags[ORDER[cur]]; renderQuestion(); saveDraft(); };
  if ($('btnCheckNow')) {
    $('btnCheckNow').onclick = () => {
      const ci = ORDER[cur];
      if (!attempt.checked) attempt.checked = {};
      attempt.checked[ci] = true;
      renderInstantFeedback(ci);
      syncPalette();
      saveDraft();
    };
  }
  $('btnSubmit').onclick = askSubmitTotal;

  function askSubmitTotal() {
    const nLeft = ORDER.filter(ci => !isAnswered(ci)).length;
    const camWarn = attempt && !attempt.camVerified ? '\n\n📷 Camera giám sát hiện không hoạt động — bài nộp sẽ được ghi nhận là KHÔNG có camera.' : '';
    modal('Xác nhận nộp bài?', (nLeft ? `⚠ Em còn ${nLeft}/${ORDER.length} câu chưa trả lời. Vẫn nộp bài ngay bây giờ?` : `Em đã hoàn thành đủ ${ORDER.length} câu. Nộp bài để chấm điểm & ghi danh Bảng xếp hạng?`) + camWarn,
      [
        { label: 'Quay lại làm tiếp' },
        { label: '✅ Nộp bài ngay', cls: 'btn-danger', fn: () => finishExam('manual') }
      ]);
  }

  function gradeSubset(orderList) {
    const fullRes = gradeExam(EXAM, answers);
    if (orderList.length === EXAM.questions.length) return fullRes;
    let score = 0, max = 0, nAnswered = 0;
    const parts = EXAM.parts || [];
    const perPart = parts.map(p => ({ part: p.part, got: 0, max: 0 }));
    orderList.forEach(ci => {
      const d = fullRes.detail[ci];
      score += d.got; max += d.max;
      if (d.answered) nAnswered++;
      const pp = perPart.find(x => x.part === d.part);
      if (pp) { pp.got += d.got; pp.max += d.max; }
    });
    return { score, max, perPart, detail: fullRes.detail, nAnswered, nQuestions: orderList.length };
  }

  function finishExam(reason) {
    if (submitted || !attempt) return;
    // Chốt các sự kiện rời tab còn treo trước khi khoá bài.
    if (hiddenTimer) { clearTimeout(hiddenTimer); hiddenTimer = null; }
    if (attempt._hiddenAt && document.hidden && Date.now() - attempt._hiddenAt >= exitGraceMs()) {
      attempt._hiddenAt = 0;
      attempt.exitTab++;
      attempt.exitLog.push(new Date().toISOString());
      logAction('exitTab', 'Rời tab quá ' + Math.round(exitGraceMs() / 1000) + 's (khi nộp)');
    }
    submitted = true;
    logAction('submit', reason === 'manual' ? 'Em bấm nộp bài' : reason === 'timeup' ? 'Hết giờ tự nộp' : reason === 'closed' ? 'Đóng đề tự nộp' : 'Kết thúc bài');
    document.body.classList.remove('exam-active');
    document.body.classList.remove('window-blurred');
    clearInterval(timerId);
    stopCameraProctor();
    const res = gradeSubset(ORDER);
    const usedSec = Math.max(1, Math.round((nowMs() - (attempt.startTs || nowMs())) / 1000));
    PTW.ls.del('ptw_draft_' + EXAM.id);

    const prevBest = PTW.ls.get('ptw_best_' + EXAM.id);
    const runs = (prevBest && prevBest.runs ? prevBest.runs : 0) + 1;
    if (!prevBest || res.score >= prevBest.score) {
      PTW.ls.set('ptw_best_' + EXAM.id, { score: res.score, max: res.max, runs, ts: new Date().toISOString() });
    } else {
      PTW.ls.set('ptw_best_' + EXAM.id, { ...prevBest, runs });
    }

    // Ghi nhận tiến độ học tập (lịch sử từng câu, streak, sổ tay câu sai).
    // Bỏ qua lượt "xem lại sau giờ đóng đề" để không làm nhiễu thống kê.
    if (window.PTWProgress && !attempt.review) {
      try { PTWProgress.recordAttempt(EXAM, ORDER, res, attempt, usedSec); }
      catch (e) { console.warn('progress:', e); }
    }

    renderResult(res, reason, usedSec);
    postAttempt(res, usedSec);
  }

  function renderLeaderboardBox(rows, myAttemptId) {
    const box = $('liveRankBox');
    if (!box) return;
    const ranked = PTW.rankRows(rows, true);
    if (!ranked.length) {
      box.innerHTML = '';
      return;
    }
    const myEntry = ranked.find(r => r.attemptId === myAttemptId) || ranked.find(r => maskName(r.name) === maskName(attempt.name) && r.class.toLowerCase() === (attempt.class || '').toLowerCase());
    const medals = ['🥇', '🥈', '🥉'];
    const topRows = ranked.slice(0, 15).map((r, i) => {
      const isMe = myEntry && r.rank === myEntry.rank;
      const badgeRank = i < 3 ? `${medals[i]} #${r.rank}` : `#${r.rank}`;
      return `<tr style="${isMe ? 'background:var(--primary-soft);font-weight:700' : ''}">
        <td><b>${badgeRank}</b></td>
        <td>${escapeHTML(isMe ? attempt.name : maskName(r.name))} ${isMe ? '<span class="badge" style="background:var(--primary);color:#fff;border:none">Bạn</span>' : ''}</td>
        <td>${escapeHTML(r.class)}</td>
        <td><b style="color:var(--primary)">${fmtScore(r.score)}</b><span class="hint">/${fmtScore(r.max)} (${r.pct.toFixed(1)}%)</span></td>
        <td>${fmtDuration(r.timeUsedSec)}</td>
      </tr>`;
    }).join('');

    box.innerHTML = `
      <div class="card" style="margin-top:16px">
        <div class="row" style="justify-content:space-between;margin-bottom:10px">
          <h3 style="margin:0">🏆 Bảng Xếp Hạng Trực Tuyến – ${escapeHTML(EXAM.title)}</h3>
          ${myEntry ? `<span class="badge" style="background:var(--ok-soft);border-color:var(--ok-border);color:var(--ok);font-size:13.5px;padding:5px 12px">🎉 Hạng hiện tại của bạn: <b>#${myEntry.rank} / ${ranked.length} học sinh</b></span>` : ''}
        </div>
        <div style="overflow-x:auto">
          <table>
            <thead><tr><th>Hạng</th><th>Học sinh</th><th>Lớp</th><th>Điểm</th><th>Thời gian làm</th></tr></thead>
            <tbody>${topRows}</tbody>
          </table>
        </div>
      </div>`;
  }

  function renderResult(res, reason, usedSec) {
    $('examArea').style.display = 'none';
    const ra = $('resultArea'); ra.style.display = '';
    const per = res.perPart.map(x => `P${x.part}: <b>${fmtScore(x.got)}</b>/${fmtScore(x.max)}`).join(' · ');
    const wrongIndices = ORDER.filter(ci => !res.detail[ci].correct);
    const pct = res.max ? Math.round((res.score / res.max) * 1000) / 10 : 0;
    const SCH = examSchedule(EXAM);
    const showKey = EXAM.showAnswersAfterSubmit && !SCH.keyHidden;
    const canRetry = !SCH.blocked;
    const prog = window.PTWProgress ? PTWProgress.examStats(EXAM.id, EXAM.questions.length) : null;
    const reasonTxt = reason === 'timeup' ? '⏰ Hết giờ — hệ thống tự nộp bài' : reason === 'closed' ? '🔒 Đến giờ đóng đề — hệ thống tự nộp bài' : '✅ Đã hoàn thành &amp; chấm điểm tự động';
    let html = `
      <div class="card" style="text-align:center;padding:28px">
        <div class="hint">${reasonTxt}${attempt.review ? ' · <b>Bài xem lại sau giờ đóng đề, không ghi điểm</b>' : ''}</div>
        <div style="font-size:54px;font-weight:800;color:var(--primary);letter-spacing:-1px">${fmtScore(res.score)}<span style="font-size:24px;color:var(--muted)">/${fmtScore(res.max)} đ (${pct}%)</span></div>
        <div class="row" style="justify-content:center">${per}</div>
        <div class="hint" style="margin-top:8px">${res.nAnswered}/${res.nQuestions} câu đã trả lời · thời gian thực tế: <b>${fmtDuration(usedSec)}</b> · rời tab ×${attempt.exitTab}</div>
        ${prog ? `<div class="hint" style="margin-top:6px">📈 Tiến độ đề này: <b>${prog.seen}/${prog.total}</b> câu đã luyện · nắm chắc <b>${prog.accuracy}%</b>${prog.wrong ? ` · <b>${prog.wrong}</b> câu cần ôn lại` : ''}</div>` : ''}
        ${SCH.keyHidden ? `<div class="banner banner-info" style="margin-top:10px">🔐 Đáp án và lời giải sẽ hiện sau giờ đóng đề${SCH.close ? ' (' + fmtVNTime(SCH.close) + ')' : ''}. Khi đó em mở lại đề này để xem.</div>` : ''}
        <div class="row" style="justify-content:center;margin-top:14px">
          ${!showKey || !canRetry ? '' : wrongIndices.length ? `<button class="btn btn-primary" id="btnRetryWrong">🔄 Luyện lại ${wrongIndices.length} câu Sai / Bỏ trống</button>` : '<span class="badge" style="background:var(--ok-soft);color:var(--ok);font-size:14px;padding:8px 14px">🎉 Xuất sắc! Đúng tuyệt đối 100% số câu!</span>'}
          ${!canRetry || SCH.assigned && !attempt.review && SCH.maxAttempts && countLocalAttempts(EXAM.id, attempt.name, attempt.class, SCH.open) + 1 >= SCH.maxAttempts ? '' : '<button class="btn" id="btnRetryAll">🔁 Làm lại đề</button>'}
          <button class="btn" data-ptw-action="print">🖨 In kết quả</button>
          ${window.PTWExport && showKey ? '<button class="btn" id="btnExportDocx">📄 Tải phiếu bài làm (.docx)</button><button class="btn" id="btnExportPdf">📕 Tải phiếu bài làm (.pdf)</button>' : ''}
          <a class="btn btn-ghost" href="hoc-sinh.html">📊 Góc Học Sinh</a>
          <a class="btn btn-ghost" href="index.html">← Về trang chủ</a>
        </div>
        <div id="sendStatus" class="hint" style="margin-top:10px">${attempt.review || EXAM.demo ? '' : '⏳ Đang báo kết quả về Bảng xếp hạng của Thầy…'}</div>
      </div>
      <div id="liveRankBox"></div>`;

    if (showKey) {
      html += '<div class="result-list">';
      ORDER.forEach((ci, k) => {
        const d = res.detail[ci];
        const q = d.q;
        const cls = d.correct ? 'ok' : 'bad';
        let inner = `<strong>Câu ${k + 1}</strong> · Phần ${d.part} · ${d.got}/${d.max} đ → ${d.correct ? '<span class="tag-ok">ĐÚNG</span>' : (d.answered ? '<span class="tag-bad">SAI</span>' : '<span class="tag-bad">BỎ TRỐNG</span>')}<br>${sanitizeHTML(q.content)}`;

        if (q.part === 1) {
          inner += `<div class="row" style="margin-top:6px">`;
          q.options.forEach((op, i) => {
            const isKey = i === q.answerIndex;
            const isMine = d.ans === i;
            inner += `<span class="badge" style="${isKey ? 'background:var(--ok-soft);border-color:var(--ok-border);color:var(--ok)' : 'opacity:.78'}">${isKey ? '✔ ' : ''}${LETTERS[i]}: ${sanitizeHTML(op)}${isMine ? ' (bạn chọn)' : ''}${isMine && !isKey ? ' ✘' : ''}</span>`;
          });
          inner += `</div>`;
        } else if (q.part === 2) {
          const al = ['a', 'b', 'c', 'd'];
          inner += (q.statements || []).map((st, i) => {
            const a = Array.isArray(d.ans) ? d.ans[i] : null;
            const ok = a === st.answer;
            return `<div class="tfrow" style="border:none;padding:4px 0;background:transparent">
              <b>${al[i]})</b> <span style="flex:1">${sanitizeHTML(st.text)}</span>
              <span>đáp án: <b>${st.answer ? 'Đ' : 'S'}</b>${a === true || a === false ? ` · bạn chọn: <b style="color:${ok ? 'var(--ok)' : 'var(--danger)'}">${a ? 'Đ' : 'S'}</b>` : ''}</span>
            </div>`;
          }).join('');
          if (d.info && d.info.note) inner += `<div class="hint">${escapeHTML(d.info.note)}</div>`;
        } else {
          inner += `<div class="hint" style="margin-top:6px">Đáp án: <b>${escapeHTML(String(q.answer))}${q.unit ? ' ' + escapeHTML(q.unit) : ''}</b>${d.ans != null && d.ans !== '' ? ` · bạn nhập: <b>${escapeHTML(String(d.ans))}</b>` : ' · chưa nhập'}</div>`;
        }
        if (q.explain) inner += `<div class="explain">💡 ${sanitizeHTML(q.explain)}</div>`;
        html += `<div class="q ${cls}">${inner}</div>`;
      });
      html += '</div>';
    }
    // Lịch sử thao tác học hỏi từ iExam: để em đối chiếu khi bị ghi nhận vi phạm.
    if (Array.isArray(attempt.actions) && attempt.actions.length) {
      const labelMap = {
        start: 'Bắt đầu làm bài', submit: 'Nộp bài', exitTab: 'Rời tab', exitShort: 'Rời tab ngắn',
        exitBack: 'Quay lại tab', exitFs: 'Thoát toàn màn hình', camOff: 'Camera bị ngắt'
      };
      const rows = attempt.actions.map(a => {
        let tm = '';
        try { tm = new Date(a.t).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); } catch (e) {}
        return `<li><b>${escapeHTML(tm)}</b> · ${escapeHTML(labelMap[a.type] || a.type)}${a.detail ? ' — ' + escapeHTML(a.detail) : ''}</li>`;
      }).join('');
      html += `<details class="card" style="margin-top:14px"><summary style="cursor:pointer;font-weight:700">📜 Lịch sử thao tác (${attempt.actions.length} sự kiện) — bấm để xem</summary>
        <ol style="margin:10px 0 0;padding-left:22px">${rows}</ol>
        <p class="hint" style="margin-top:8px">Rời tab dưới ${Math.round(exitGraceMs() / 1000)}s được ghi nhận nhưng <b>không tính</b> là vi phạm. Nếu bị ghi nhận oan, em giữ lại lịch sử này để thầy/cô đối chiếu.</p>
      </details>`;
    }
    ra.innerHTML = html;
    if ($('btnRetryWrong')) $('btnRetryWrong').onclick = () => startExam(wrongIndices);
    if ($('btnRetryAll')) $('btnRetryAll').onclick = () => startExam(null);
    if ($('btnExportDocx') && window.PTWExport) $('btnExportDocx').onclick = () => window.PTWExport.downloadAttemptDocx(EXAM, attempt, ORDER, res, usedSec);
    if ($('btnExportPdf') && window.PTWExport) $('btnExportPdf').onclick = () => window.PTWExport.downloadAttemptPdf(EXAM, attempt, ORDER, res, usedSec);
  }

  function payload(res, usedSec) {
    const per = {}; res.perPart.forEach(x => { per['part' + x.part] = Math.round(x.got * 100) / 100; });
    // Khóa theo số thứ tự câu GỐC trong file đề (Q1, Q2…) để trang báo cáo thống kê từng câu dù đề bị trộn.
    const detail = {};
    ORDER.forEach(ci => { detail['Q' + (ci + 1)] = res.detail[ci].got; });
    return {
      ts: new Date().toISOString(), brand: CFG.brand || 'Phòng Thi 24/7',
      examId: EXAM.id, examTitle: EXAM.title, code: attempt.code,
      attemptId: attempt.attemptId, revision: EXAM_REVISION, receiptToken: PTW.sheet.token(), order: ORDER.slice(),
      name: attempt.name, class: attempt.class, sbd: attempt.sbd,
      score: Math.round(res.score * 100) / 100, max: res.max,
      pct: res.max ? Math.round(res.score / res.max * 1000) / 10 : 0,
      per: per, answered: res.nAnswered, total: res.nQuestions,
      timeUsedSec: usedSec,
      timeUsedMin: Math.max(1, Math.round(usedSec / 60)),
      exitTab: attempt.exitTab, exitFs: attempt.exitFs,
      camVerified: !!attempt.camVerified,
      camWarns: +(attempt.camWarns || 0),
      ua: navigator.userAgent,
      maxAttempts: examSchedule(EXAM).maxAttempts || 0,
      detail: JSON.stringify(detail),
      answers: JSON.stringify(Object.fromEntries(ORDER.filter(i => answers[i] !== undefined).map(i => [i, answers[i]])))
    };
  }

  function getActiveScriptUrl() {
    return (PTW.ls.get('ptw_custom_gs_url') || (CFG && CFG.appsScriptUrl) || '').trim();
  }

  async function postAttempt(res, usedSec) {
    const st = $('sendStatus');
    const p = payload(res, usedSec);

    const localList = PTW.ls.get('ptw_local_submissions') || [];
    localList.unshift({
      attemptId: p.attemptId,
      ts: p.ts,
      review: !!attempt.review,
      'Thời điểm nộp': fmtDateTime(new Date(p.ts)),
      'examId': p.examId,
      'Tên đề': p.examTitle,
      'Mã phòng': p.code,
      'Họ tên': p.name,
      'Lớp': p.class,
      'SBD': p.sbd,
      'Điểm': p.score,
      'Tối đa': p.max,
      '%': p.pct,
      'P1': p.per.part1 || 0,
      'P2': p.per.part2 || 0,
      'P3': p.per.part3 || 0,
      'timeUsedSec': p.timeUsedSec,
      'Làm/phút': fmtDuration(p.timeUsedSec),
      'Rời tab': p.exitTab,
      'Thoát FS': p.exitFs,
      'camVerified': p.camVerified,
      'camWarns': p.camWarns,
      'Camera': p.camVerified ? ('📷 Có Cam' + (p.camWarns ? ` (⚠×${p.camWarns})` : ' ✓')) : '—',
      'Số câu TL': p.answered,
      'Tổng câu': p.total,
      'Chi tiết điểm câu (JSON)': p.detail,
      'Đáp án (JSON)': p.answers,
      'Lịch sử thao tác (JSON)': JSON.stringify(attempt.actions || []),
      'Giải thích vi phạm': (attempt.actions || []).filter(a => a.type === 'exitTab' || a.type === 'exitFs').map(a => fmtDateTime(new Date(a.t)) + ' ' + (a.detail || a.type)).join('; ')
    });
    PTW.ls.set('ptw_local_submissions', localList.slice(0, 500));
    if (attempt.review) {
      if (st) st.innerHTML = '🔒 Đề đã đóng: bài xem lại không gửi điểm về cho thầy/cô.';
      return;
    }
    if (EXAM.demo) {
      // Đề dùng thử cho khách: không gửi lên Sheet, không lẫn vào bảng xếp hạng của lớp.
      if (st) st.innerHTML = '🧪 Đề dùng thử: điểm chỉ lưu trên máy này, không gửi đi đâu.';
      return;
    }

    const gsUrl = getActiveScriptUrl();
    if (gsUrl) {
      // Đã cấu hình Google Sheet: Sheet là nơi lưu điểm chính, bảng xếp hạng đọc từ Sheet.
      try { PTW.pending.add(gsUrl, p); }
      catch (e) { if (st) st.textContent = 'Chưa xếp hàng gửi được: ' + e.message + '. Kết quả có trong lịch sử máy này.'; return; }
      await flushPending();
      try {
        const res = await PTW.sheet.top(gsUrl, EXAM.id);
        if (res && Array.isArray(res.rows)) renderLeaderboardBox(res.rows, p.attemptId);
      } catch (e) {}
      return;
    }

    if (st) st.textContent = '💾 Đã lưu kết quả trên thiết bị. Chưa cấu hình Apps Script để gửi bài.';
  }

  async function flushPending() {
    const gsUrl = getActiveScriptUrl();
    if (!gsUrl) return;
    // A second caller waits for the running pass, then includes newly queued work.
    if (pendingFlush) { await pendingFlush; return flushPending(); }
    pendingFlush = PTW.pending.flush(gsUrl);
    try {
      const r = await pendingFlush, st = $('sendStatus');
      if (st) st.textContent = r.remaining || r.legacy
        ? `💾 Còn ${r.remaining + r.legacy} bài chờ xác nhận trên máy.${r.legacy ? ' Bài chờ cũ cần đối chiếu thủ công.' : ''}${r.error ? ' Máy chủ chưa xác nhận: ' + r.error : ''}`
        : r.confirmed ? '✅ Máy chủ đã xác nhận ghi bài vào Google Sheet.' : '💾 Không có bài chờ gửi.';
    } catch (e) { if ($('sendStatus')) $('sendStatus').textContent = 'Chưa xác nhận đồng bộ: ' + e.message; }
    finally { pendingFlush = null; }
  }

  let draftThrottle = null;
  function saveDraftThrottled() { if (!draftThrottle) draftThrottle = setTimeout(() => { draftThrottle = null; saveDraft(); }, 800); }
  function saveDraft() {
    if (submitted || !attempt) return;
    PTW.ls.set('ptw_draft_' + EXAM.id, { attempt, answers, cur, order: ORDER,
      contentVersion: EXAM.contentVersion, revision: EXAM_REVISION });
  }

  async function resumeDraft(d) {
    if (!await refreshExamPolicy()) return;
    const S = examSchedule(EXAM);
    if (scheduleBlocked(S)) return;
    if (EXAM.strictSchedule && S.open && !(d.attempt.startTs >= S.open)) {
      modal('Bài nháp ngoài lịch thi', 'Bài nháp này được tạo trước giờ mở đề. Em chọn Bỏ bài cũ, làm mới để làm bài trong lịch được giao.',
        [{ label: 'Đã hiểu', cls: 'btn-primary' }]);
      return;
    }
    attempt = d.attempt; answers = d.answers || {}; cur = d.cur || 0; submitted = false;
    attempt.camRequested = !!($('chkCamProctor') && $('chkCamProctor').checked);
    attempt.camVerified = false;
    if (S.assigned && S.state !== 'closed') {
      attempt.mode = attempt.rawMode = 'exam';
      attempt.review = false;
      attempt.unlimitedTime = false;
      attempt.customDurMin = EXAM.durationMin || 50;
      attempt.deadline = Math.min(attempt.deadline || Infinity,
        attempt.startTs + attempt.customDurMin * 60000, S.close || Infinity);
    }
    if (!attempt.checked) attempt.checked = {};
    if (!attempt.strikes) attempt.strikes = {};
    ORDER = Array.isArray(d.order) && d.order.length ? d.order.slice() : EXAM.questions.map((_, i) => i);
    let mixedParts = false;
    for (let i = 1; i < ORDER.length; i++) {
      if ((EXAM.questions[ORDER[i]].part || 1) < (EXAM.questions[ORDER[i - 1]].part || 1)) { mixedParts = true; break; }
    }
    if (mixedParts && attempt.shuffles && Array.isArray(attempt.shuffles.optMaps)) {
      const pairs = ORDER.map((ci, idx) => ({ ci, map: attempt.shuffles.optMaps[idx], part: EXAM.questions[ci].part || 1, idx }));
      pairs.sort((a, b) => (a.part - b.part) || (a.idx - b.idx));
      ORDER = pairs.map(p => p.ci);
      attempt.shuffles.optMaps = pairs.map(p => p.map);
      saveDraft();
    }
    if (examSchedule(EXAM).blocked) {
      stopCameraProctor();
      attempt = null;
      scheduleBlocked(examSchedule(EXAM));
      return;
    }
    attempt.camPending = !!attempt.camRequested;
    if (CFG.blockCopy && attempt.mode === 'exam') installCopyBlock();
    installCheaters();
    if (CFG.requireFullscreen && attempt.mode === 'exam') tryFullscreen();
    $('enterArea').style.display = 'none';
    clearInterval(entryScheduleId);
    $('examArea').style.display = '';
    document.body.classList.add('exam-active');
    window.scrollTo(0, 0);
    const modeTag = attempt.unlimitedTime ? ' · [♾️ Vô hạn thời gian]' : ` · [${attempt.customDurMin || EXAM.durationMin} phút]`;
    $('miniTitle').textContent = EXAM.title + modeTag;
    $('miniStudent').textContent = `${attempt.name} · Lớp ${attempt.class}`;
    buildPalette(); renderQuestion(); saveDraft();
    clearInterval(timerId);
    timerId = setInterval(tick, 1000); tick();
    if (attempt.camRequested) {
      const currentAttempt = attempt;
      startCameraProctor().then(ok => {
        if (attempt !== currentAttempt) return;
        currentAttempt.camPending = false;
        if (ok) hideCameraNotice();
        else if (!submitted) showCameraNotice();
        saveDraft();
      });
    } else {
      stopCameraProctor();
    }
  }

  document.addEventListener('visibilitychange', async () => {
    if (document.hidden || !EXAM || !EXAM.strictSchedule) return;
    if (await refreshExamPolicy() && attempt && !submitted) {
      const S = examSchedule(EXAM);
      if (S.close) attempt.deadline = Math.min(attempt.deadline, S.close);
      saveDraft();
      tick();
    }
  });
  boot();
})();
