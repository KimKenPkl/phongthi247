# -*- coding: utf-8 -*-
r"""Nhập kho đề kiểm tra định kì lần 10 (29/11/2026) vào web Phòng Thi 24/7.

Một lần dùng, giữ nguyên nội dung tệp nguồn:
  - Sao chép 78 tệp từ thư mục giải nén RAR sang
    data/docs/ktdk-lan10-20261129/<môn>/ với tên ASCII ổn định cho URL.
  - Tính SHA-256 từng tệp, ghi tên gốc và vai trò vào
    data/archive/ktdk-lan10-20261129.json.
  - Không chuyển đổi định dạng, không sửa nội dung, không đổi ngày tệp.

Chạy (PowerShell):
    $env:PYTHONUTF8=1
    python scripts/archive/import_ktdk_lan10_20261129.py `
      --src "C:\Users\LENOVO\AppData\Local\Temp\opencode\lan10_20261129\LẦN 10_29.11.2026"
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEST_ROOT = ROOT / "data" / "docs" / "ktdk-lan10-20261129"
MANIFEST = ROOT / "data" / "archive" / "ktdk-lan10-20261129.json"

ROUND = {
    "id": "ktdk-lan10-20261129",
    "title": "Kiểm tra định kì lần 10",
    "date": "2026-11-29",
    "dateLabel": "29/11/2026",
    "sourceName": "LẦN 10_29.11.2026.rar",
    "sourceBytes": 25971156,
    "sourceSha256": "9300f18c4b5a2f005086a689f900dcac51bcf08713d5511ca0f8b26bf90431fd",
}

SUBJECTS = [
    ("toan", "Toán", "1.TOÁN", "toan",
     "Đề theo các mã lớp 127, 132, 137, 142 (GV + HS + bản in PDF) và đáp án Toán 12."),
    ("vat-li", "Vật lí", "2.VẬT LÝ", "ly",
     "Đề gốc, bốn mã đề 101–104 kèm bản in PDF và bảng đáp án Excel."),
    ("hoa-hoc", "Hóa học", "3.HÓA HỌC", "hoa",
     "Mã 101 có DOCX và PDF; mã 102–104 chỉ có PDF. Đáp án gồm bảng Excel và ảnh chụp."),
    ("sinh-hoc", "Sinh học", "4.SINH HỌC", "sinh",
     "Bốn mã đề 101–104 kèm bản in PDF và bảng đáp án Excel."),
    ("ngu-van", "Ngữ văn", "5.NGỮ VĂN", "van",
     "Một bản PDF. Tên tệp gốc ghi “Lần 9” và ngày 28.11.26; giữ nguyên theo nguồn."),
    ("tieng-anh", "Tiếng Anh", "6.TIẾNG ANH", "tieng-anh",
     "Bốn mã đề 101–104 kèm bản in PDF và bảng đáp án Excel."),
    ("tin-hoc", "Tin học", "7.TIN HỌC", "tin",
     "Bốn mã đề 101–104 kèm bản in PDF và bảng đáp án Excel."),
    ("lich-su", "Lịch sử", "8.LỊCH SỬ", "su",
     "Đề gốc, bốn mã đề 101–104 kèm bản in PDF và bảng đáp án Excel."),
    ("ktpl", "Giáo dục kinh tế và pháp luật", "9.KTPL", None,
     "Đề gốc và bốn mã đề 101–104 dạng .docm (có macro), kèm PDF và bảng đáp án Excel."),
]

ROLE_ORDER = {
    "de-goc": 0,
    "de-hs": 1,
    "de-gv": 2,
    "ban-in": 3,
    "dap-an": 4,
    "du-lieu": 5,
}

ROLE_LABEL = {
    "de-goc": "Đề gốc",
    "de-hs": "Đề học sinh",
    "de-gv": "Đề + đáp án GV",
    "ban-in": "Bản in PDF",
    "dap-an": "Đáp án",
    "du-lieu": "Dữ liệu chấm",
}

NUM_CODE = re.compile(r"^ma(?:[ _]?de)?[ _]?(\d{3})$", re.I)
GV_HS = re.compile(r"^(\d{3})[ _](gv|hs)$", re.I)


def classify(filename: str) -> tuple[str, str, str]:
    """Trả về (vai trò, tên tệp đích, nhãn hiển thị)."""
    path = Path(filename)
    stem = path.stem
    ext = path.suffix.lower()
    low = filename.lower()

    if ext == ".xlsx":
        if "dap_an_excel" in low:
            dest = "dap-an-excel-qm-2025.xlsx" if "2025" in low else "dap-an-excel-qm.xlsx"
            return "du-lieu", dest, "Bảng đáp án cho app QM (Excel)"
        if "hoa-l10" in low:
            return "dap-an", "dap-an-hoa-l10.xlsx", "Đáp án Hóa – bảng Excel"
        raise ValueError(f"Không rõ loại Excel: {filename}")

    if ext == ".png":
        return "dap-an", "dap-an-hoa-lan-10.png", "Đáp án Hóa – ảnh chụp"

    if low.startswith("de_goc"):
        return "de-goc", f"de-goc{ext}", "Đề gốc"

    if low.startswith("đáp án") or "ktđk" in low or "ktdk" in low:
        return "dap-an", "dap-an-toan-12.docx", "Đáp án Toán 12 (Word)"

    m = re.fullmatch(r"(\d{3})_(gv|hs)", stem, re.I)
    if m:
        code, kind = m.group(1), m.group(2).lower()
        if kind == "gv":
            return "de-gv", f"{code}-gv{ext}", f"Đề + đáp án GV – {code}"
        if ext == ".pdf":
            return "ban-in", f"{code}-hs.pdf", f"Bản in HS – {code}"
        return "de-hs", f"{code}-hs{ext}", f"Đề học sinh – {code}"

    m = NUM_CODE.fullmatch(stem)
    if m:
        code = m.group(1)
        if ext == ".pdf":
            return "ban-in", f"ma-de-{code}.pdf", f"Bản in mã đề {code}"
        return "de-hs", f"ma-de-{code}{ext}", f"Mã đề {code}"

    if ext == ".pdf" and "ngữ văn" in low:
        return "de-hs", "de-ngu-van-12.pdf", "Đề Ngữ văn 12 (PDF)"

    raise ValueError(f"Không rõ loại tệp: {filename}")


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True, help="Thư mục đã giải nén RAR")
    src = Path(ap.parse_args().src).resolve()
    if not src.is_dir():
        raise SystemExit(f"Không thấy thư mục nguồn: {src}")

    subjects = []
    total_files = 0
    total_bytes = 0
    seen_dest: set[Path] = set()

    for sid, name, folder, category, note in SUBJECTS:
        sdir = src / folder
        if not sdir.is_dir():
            raise SystemExit(f"Thiếu thư mục môn: {sdir}")
        outdir = DEST_ROOT / sid
        outdir.mkdir(parents=True, exist_ok=True)
        files = []
        for f in sorted(sdir.iterdir()):
            if not f.is_file():
                continue
            role, dest_name, label = classify(f.name)
            dest = outdir / dest_name
            if dest in seen_dest:
                raise SystemExit(f"Trùng tên đích: {dest}")
            seen_dest.add(dest)
            shutil.copy2(f, dest)
            digest = sha256(dest)
            files.append({
                "label": label,
                "role": role,
                "path": dest.relative_to(ROOT).as_posix(),
                "bytes": dest.stat().st_size,
                "sha256": digest,
                "original": f"{folder}/{f.name}",
                "sourceModified": datetime.fromtimestamp(f.stat().st_mtime).isoformat(timespec="seconds"),
            })
            total_files += 1
            total_bytes += dest.stat().st_size

        files.sort(key=lambda x: (ROLE_ORDER[x["role"]], x["label"], x["path"]))
        subjects.append({
            "id": sid,
            "name": name,
            "category": category,
            "note": note,
            "fileCount": len(files),
            "bytes": sum(x["bytes"] for x in files),
            "files": files,
        })

    manifest = {
        "schema": 1,
        "updated": "2026-11-30",
        "rounds": [{
            **ROUND,
            "fileCount": total_files,
            "bytes": total_bytes,
            "subjects": subjects,
            "notes": [
                {"level": "info", "text": "Tệp giữ nguyên nội dung; chỉ đổi tên sang ASCII để URL ổn định. Tên gốc nằm ở trường original."},
                {"level": "info", "text": "Kho công khai có cả đáp án và bảng chấm. Cân nhắc trước khi chia sẻ rộng ngoài phạm vi lớp."},
                {"level": "warning", "text": "Môn KTPL: tệp .docm có macro. Chỉ mở từ nguồn tin cậy và giữ Protected View."},
                {"level": "warning", "text": "Môn Hóa: nguồn chỉ có DOCX cho mã 101; mã 102–104 chỉ có PDF."},
                {"level": "warning", "text": "Môn Ngữ văn: tên tệp gốc ghi “Lần 9” và ngày 28.11.26; nội dung giữ nguyên theo nguồn."},
            ],
        }],
    }

    MANIFEST.parent.mkdir(parents=True, exist_ok=True)
    MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Đã nhập {total_files} tệp, {total_bytes} byte vào {DEST_ROOT.relative_to(ROOT)}")
    print(f"Manifest: {MANIFEST.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
