#!/usr/bin/env python3
"""experiment-report 渲染插件：按官方模板把 content.json 排版为 .docx。

用法：
    python build_report.py --template 模板.docx --content content.json --out 输出.docx

content.json 结构见 SKILL.md 第 2、4 节；本脚本只负责排版，不生成事实内容。
"""
import argparse
import json
import os
import sys

from docx import Document
from docx.shared import Pt, Cm
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

BODY_FONT = "宋体"
CODE_FONT = "Consolas"
BODY_SIZE = 12
CODE_SIZE = 9
SMALL_SIZE = 10.5


def set_run_font(run, name=BODY_FONT, size=BODY_SIZE, bold=False):
    run.font.name = name
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:eastAsia"), BODY_FONT if name == CODE_FONT else name)
    run.font.size = Pt(size)
    run.font.bold = bold


def replace_paragraph_text(para, text):
    runs = para.runs
    if runs:
        runs[0].text = text
        for r in runs[1:]:
            r._element.getparent().remove(r._element)
    else:
        para.add_run(text)


def fill_cover(doc, cover):
    for para in doc.paragraphs:
        text = para.text.strip()
        if text.startswith("实验项目"):
            replace_paragraph_text(para, "实验项目  " + cover["project"])
        elif text.startswith("实验地点"):
            replace_paragraph_text(para, "实验地点  " + cover["place"])
        elif text.startswith("专 业"):
            replace_paragraph_text(
                para, "专 业  " + cover["major"] + "    班 级  " + cover["klass"]
            )
        elif text.startswith("学 号"):
            replace_paragraph_text(
                para, "学 号  " + cover["sid"] + "    姓 名  " + cover["name"]
            )
        elif text.startswith("年") and "月" in text and "日" in text:
            replace_paragraph_text(para, cover["date"])


def add_body(cell, anchor, block, bold=False, indent=True):
    p = cell.add_paragraph()
    anchor.addnext(p._element)
    anchor = p._element
    pf = p.paragraph_format
    pf.space_before = Pt(2)
    pf.space_after = Pt(2)
    pf.line_spacing = 1.5
    if indent:
        pf.first_line_indent = Pt(BODY_SIZE * 2)
    run = p.add_run(block["text"])
    set_run_font(run, BODY_FONT, BODY_SIZE, bold=bold)
    return anchor


def add_code(cell, anchor, block, base_dir):
    if block.get("file"):
        cap = cell.add_paragraph()
        anchor.addnext(cap._element)
        anchor = cap._element
        crun = cap.add_run("代码来源：" + block["file"])
        set_run_font(crun, BODY_FONT, SMALL_SIZE, bold=False)
    for line in block["lines"]:
        p = cell.add_paragraph()
        anchor.addnext(p._element)
        anchor = p._element
        pf = p.paragraph_format
        pf.space_before = Pt(0)
        pf.space_after = Pt(0)
        pf.line_spacing = 1.15
        run = p.add_run(line if line else " ")
        set_run_font(run, CODE_FONT, CODE_SIZE)
    return anchor


def add_table(cell, anchor, block):
    headers = block["headers"]
    rows = block["rows"]
    table = cell.add_table(rows=1 + len(rows), cols=len(headers))
    table.style = "Table Grid"
    anchor.addnext(table._element)
    anchor = table._element

    def fill(cell_obj, text, bold=False):
        para = cell_obj.paragraphs[0]
        para.paragraph_format.space_before = Pt(1)
        para.paragraph_format.space_after = Pt(1)
        run = para.add_run(text)
        set_run_font(run, BODY_FONT, SMALL_SIZE, bold=bold)

    for j, h in enumerate(headers):
        fill(table.rows[0].cells[j], h, bold=True)
    for i, row in enumerate(rows):
        for j, val in enumerate(row):
            fill(table.rows[i + 1].cells[j], val)
    return anchor


def add_image(cell, anchor, block, base_dir):
    rel = block["path"]
    path = rel if os.path.isabs(rel) else os.path.join(base_dir, rel)
    p = cell.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    anchor.addnext(p._element)
    anchor = p._element
    run = p.add_run()
    run.add_picture(path, width=Cm(13.5))

    cap = cell.add_paragraph()
    cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
    anchor.addnext(cap._element)
    anchor = cap._element
    crun = cap.add_run(block["caption"])
    set_run_font(crun, BODY_FONT, SMALL_SIZE)
    return anchor


def render_sections(doc, sections, base_dir):
    if len(doc.tables) != 1:
        print("警告：模板表格数量为 %d，预期 1" % len(doc.tables), file=sys.stderr)
    table = doc.tables[0]
    for row_index, section in enumerate(sections):
        cell = table.rows[row_index].cells[0]
        for para in list(cell.paragraphs[1:]):
            para._element.getparent().remove(para._element)
        anchor = cell.paragraphs[0]._element
        for block in section["blocks"]:
            kind = block["type"]
            if kind == "p":
                anchor = add_body(cell, anchor, block)
            elif kind == "h":
                block = dict(block)
                block["text"] = block["text"]
                anchor = add_body(cell, anchor, block, bold=True, indent=False)
            elif kind == "code":
                anchor = add_code(cell, anchor, block, base_dir)
            elif kind == "table":
                anchor = add_table(cell, anchor, block)
            elif kind == "image":
                anchor = add_image(cell, anchor, block, base_dir)
            else:
                print("忽略未知块类型：%s" % kind, file=sys.stderr)


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser()
    ap.add_argument("--template", required=True)
    ap.add_argument("--content", default=os.path.join(here, "content.json"))
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    with open(args.content, "r", encoding="utf-8") as f:
        spec = json.load(f)

    doc = Document(args.template)
    fill_cover(doc, spec["cover"])
    render_sections(doc, spec["sections"], os.path.dirname(os.path.abspath(args.content)))

    out_dir = os.path.dirname(os.path.abspath(args.out))
    os.makedirs(out_dir, exist_ok=True)
    doc.save(args.out)
    print("已生成：" + args.out)


if __name__ == "__main__":
    main()
