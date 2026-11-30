/* Trang kho lưu trữ đề định kì: đọc manifest JSON và render bảng tệp.
 * Không nhúng dữ liệu vào HTML để thêm đợt mới chỉ cần thêm một manifest.
 */
(async () => {
  const root = document.getElementById('archiveRoot');
  const btnTheme = document.getElementById('btnTheme');
  if (btnTheme) {
    const syncTheme = () => {
      btnTheme.textContent = document.documentElement.getAttribute('data-theme') === 'dark'
        ? 'THEME: MONOCHROM DARK'
        : 'THEME: BARYTA LIGHT';
    };
    syncTheme();
    btnTheme.onclick = () => { PTW.theme.toggle(); syncTheme(); };
  }

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));

  const fmtBytes = (n) => {
    if (!Number.isFinite(n)) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace('.', ',')} KB`;
    return `${(n / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  };

  const ROLE_LABEL = {
    'de-goc': 'Đề gốc',
    'de-hs': 'Đề HS',
    'de-gv': 'Đề + ĐA GV',
    'ban-in': 'Bản in',
    'dap-an': 'Đáp án',
    'du-lieu': 'Dữ liệu chấm'
  };

  const shortHash = (h) => h ? `${h.slice(0, 12)}…${h.slice(-8)}` : '';

  let data;
  try {
    const res = await fetch('data/archive/ktdk-lan10-20261129.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
  } catch (e) {
    root.innerHTML = `<div class="card"><h2 style="margin-top:0">Chưa tải được manifest</h2>
      <p class="hint">Kiểm tra kết nối rồi tải lại trang. Tệp dữ liệu:
      <a href="data/archive/ktdk-lan10-20261129.json" download>ktdk-lan10-20261129.json</a>.</p></div>`;
    return;
  }

  const rounds = Array.isArray(data.rounds) ? data.rounds : [];
  if (!rounds.length) {
    root.innerHTML = '<div class="card">Kho lưu trữ chưa có đợt nào.</div>';
    return;
  }

  root.innerHTML = rounds.map((r) => {
    const subjects = Array.isArray(r.subjects) ? r.subjects : [];
    const stats = `
      <div class="archive-stats">
        <div><strong>${subjects.length}</strong><span>môn</span></div>
        <div><strong>${Number(r.fileCount || 0)}</strong><span>tệp</span></div>
        <div><strong>${fmtBytes(r.bytes)}</strong><span>dung lượng</span></div>
        <div><strong>${esc(r.dateLabel || '')}</strong><span>ngày kiểm tra</span></div>
      </div>`;

    const source = `
      <p class="hint" style="margin:8px 0 0">
        Nguồn: <code>${esc(r.sourceName || '')}</code> · ${fmtBytes(r.sourceBytes)}
        · SHA-256 <code class="sha" title="${esc(r.sourceSha256 || '')}">${esc(shortHash(r.sourceSha256))}</code>
        · <a href="data/archive/ktdk-lan10-20261129.json" download>Tải manifest JSON</a>
      </p>`;

    const notes = (r.notes || []).map((n) => `
      <div class="banner ${n.level === 'warning' ? 'banner-warn' : 'banner-info'}" style="margin:0 0 10px">
        ${esc(n.text)}
      </div>`).join('');

    const index = subjects.map((s, i) => `
      <a href="#mon-${esc(s.id)}">${String(i + 1).padStart(2, '0')} · ${esc(s.name)}</a>`).join('');

    const cards = subjects.map((s, i) => {
      const rows = (s.files || []).map((f) => {
        const ext = String(f.path || '').split('.').pop().toUpperCase();
        const macro = f.path && f.path.endsWith('.docm')
          ? ' <span class="badge badge-warn">MACRO</span>' : '';
        return `
          <tr>
            <td>
              <a class="file-link" href="${esc(f.path)}" download>${esc(f.label)}</a>${macro}
              <span class="orig">${esc(f.original)}</span>
            </td>
            <td><span class="badge">${esc(ROLE_LABEL[f.role] || f.role)}</span> <span class="badge">${esc(ext)}</span></td>
            <td class="num">${fmtBytes(f.bytes)}</td>
            <td><code class="sha" title="${esc(f.sha256)}">${esc(shortHash(f.sha256))}</code></td>
          </tr>`;
      }).join('');

      return `
        <article class="card archive-subject" id="mon-${esc(s.id)}">
          <div class="exam-card-top">
            <span class="subj-code">${String(i + 1).padStart(2, '0')} // ${esc(String(s.name).toUpperCase())}</span>
            <div class="meta">
              <span class="badge">${Number(s.fileCount || 0)} TỆP</span>
              <span class="badge">${fmtBytes(s.bytes)}</span>
            </div>
          </div>
          <h2 class="archive-subject-title">${esc(s.name)}</h2>
          <p class="hint" style="margin:0 0 14px">${esc(s.note || '')}</p>
          <div class="table-wrap">
            <table aria-label="Tệp môn ${esc(s.name)}">
              <thead><tr><th>Tệp / tên gốc</th><th>Loại</th><th class="num">Kích thước</th><th>SHA-256</th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
        </article>`;
    }).join('');

    return `
      <section class="card" aria-labelledby="round-title">
        <div class="leica-kicker"><span class="leica-dot" style="width:7px;height:7px"></span> KỲ KIỂM TRA ĐỊNH KÌ</div>
        <h2 id="round-title" class="archive-round-title">${esc(r.title)}</h2>
        <p class="hint" style="margin:0 0 6px">Ngày ${esc(r.dateLabel || '')} · ${subjects.length} môn · ${Number(r.fileCount || 0)} tệp. Tệp tải trực tiếp từ GitHub Pages.</p>
        ${stats}
        ${source}
      </section>
      ${notes}
      <nav class="archive-index" aria-label="Môn học">${index}</nav>
      ${cards}`;
  }).join('');

  if (location.hash) {
    const target = document.getElementById(location.hash.slice(1));
    if (target) target.scrollIntoView();
  }
})();
