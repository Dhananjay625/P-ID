from pathlib import Path

from docx import Document
from docx.enum.text import WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor


OUT = Path(__file__).with_name("Qwen_Laptop_Setup_Guide.docx")


def set_cell_shading(cell, fill):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:fill"), fill)
    tc_pr.append(shd)


def set_cell_width(cell, width_dxa):
    tc_pr = cell._tc.get_or_add_tcPr()
    tc_w = tc_pr.find(qn("w:tcW"))
    if tc_w is None:
        tc_w = OxmlElement("w:tcW")
        tc_pr.append(tc_w)
    tc_w.set(qn("w:w"), str(width_dxa))
    tc_w.set(qn("w:type"), "dxa")


def add_code(doc, text):
    para = doc.add_paragraph()
    para.paragraph_format.space_after = Pt(6)
    run = para.add_run(text)
    run.font.name = "Consolas"
    run._element.rPr.rFonts.set(qn("w:eastAsia"), "Consolas")
    run.font.size = Pt(9)
    run.font.color.rgb = RGBColor(20, 37, 55)
    para.paragraph_format.left_indent = Inches(0.18)
    para.paragraph_format.right_indent = Inches(0.1)
    para.paragraph_format.line_spacing = 1.05


def add_bullet(doc, text):
    para = doc.add_paragraph(style="List Bullet")
    para.paragraph_format.space_after = Pt(3)
    para.add_run(text)


def main():
    doc = Document()
    section = doc.sections[0]
    section.top_margin = Inches(0.8)
    section.bottom_margin = Inches(0.8)
    section.left_margin = Inches(0.8)
    section.right_margin = Inches(0.8)

    styles = doc.styles
    normal = styles["Normal"]
    normal.font.name = "Calibri"
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), "Calibri")
    normal.font.size = Pt(11)
    normal.paragraph_format.space_after = Pt(6)
    normal.paragraph_format.line_spacing = 1.25

    for style_name, size, color in [
        ("Heading 1", 16, "2E74B5"),
        ("Heading 2", 13, "2E74B5"),
        ("Heading 3", 12, "1F4D78"),
    ]:
        style = styles[style_name]
        style.font.name = "Calibri"
        style._element.rPr.rFonts.set(qn("w:eastAsia"), "Calibri")
        style.font.size = Pt(size)
        style.font.color.rgb = RGBColor.from_string(color)
        style.font.bold = True

    title = doc.add_paragraph()
    title.paragraph_format.space_after = Pt(3)
    run = title.add_run("ExtractIQ Qwen Laptop Setup Guide")
    run.font.name = "Calibri"
    run._element.rPr.rFonts.set(qn("w:eastAsia"), "Calibri")
    run.font.size = Pt(22)
    run.font.bold = True
    run.font.color.rgb = RGBColor.from_string("1F4D78")

    subtitle = doc.add_paragraph()
    subtitle.add_run("Standalone local Qwen3-VL test workflow for P&ID JSON extraction").italic = True

    doc.add_heading("What This Installs", level=1)
    add_bullet(doc, "The laptop script dependencies: PDF rendering, image handling, and JSON output support.")
    add_bullet(doc, "The Qwen runtime: PyTorch, Transformers, Qwen VL utilities, and Hugging Face tooling.")
    add_bullet(doc, "The Qwen model weights: downloaded from Hugging Face into llm-lab\\models.")
    add_bullet(doc, "No AWS, no OpenAI API key, no ExtractIQ frontend connection.")

    table = doc.add_table(rows=1, cols=2)
    table.style = "Table Grid"
    table.autofit = False
    table.rows[0].cells[0].text = "Part"
    table.rows[0].cells[1].text = "Purpose"
    for cell in table.rows[0].cells:
        set_cell_shading(cell, "E8EEF5")
        for paragraph in cell.paragraphs:
            for run in paragraph.runs:
                run.bold = True
    rows = [
        ("requirements.txt", "Installs the ExtractIQ test client dependencies only. It does not install Qwen."),
        ("transformers + torch + qwen-vl-utils", "Installs the code needed to run Qwen locally."),
        ("huggingface-cli download", "Downloads the actual Qwen model weights."),
        ("extract_pid_qwen_local.py", "Renders the P&ID, loads context docs, runs Qwen, and writes JSON output."),
    ]
    for left, right in rows:
        cells = table.add_row().cells
        cells[0].text = left
        cells[1].text = right
    for row in table.rows:
        set_cell_width(row.cells[0], 2600)
        set_cell_width(row.cells[1], 6500)

    doc.add_heading("Commands From Step 5", level=1)
    doc.add_heading("5. Go To The Lab Folder", level=2)
    add_code(doc, 'cd "D:\\University\\Third Year\\Trimester 1\\Projects\\P&ID AI\\extractiq\\llm-lab"')

    doc.add_heading("6. Create And Activate Python Environment", level=2)
    add_code(doc, "py -3.11 -m venv .venv\n.\\.venv\\Scripts\\Activate.ps1\npython -m pip install --upgrade pip setuptools wheel")
    doc.add_paragraph("If PowerShell blocks activation, run:")
    add_code(doc, "Set-ExecutionPolicy -Scope CurrentUser RemoteSigned\n.\\.venv\\Scripts\\Activate.ps1")

    doc.add_heading("7. Install Script Dependencies", level=2)
    add_code(doc, "pip install -r requirements.txt")
    doc.add_paragraph("This does not install Qwen. It only installs Client-side helper libraries.")

    doc.add_heading("8. Install Qwen Runtime", level=2)
    doc.add_paragraph("For an NVIDIA GPU laptop:")
    add_code(doc, "pip install torch torchvision --index-url https://download.pytorch.org/whl/cu124\npip install git+https://github.com/huggingface/transformers\npip install accelerate qwen-vl-utils huggingface_hub")
    doc.add_paragraph("For CPU-only testing, which will be much slower:")
    add_code(doc, "pip install torch torchvision\npip install git+https://github.com/huggingface/transformers\npip install accelerate qwen-vl-utils huggingface_hub")

    doc.add_heading("9. Download Qwen", level=2)
    doc.add_paragraph("Start with the smaller 4B model:")
    add_code(doc, 'huggingface-cli download Qwen/Qwen3-VL-4B-Instruct --local-dir ".\\models\\Qwen3-VL-4B-Instruct"')
    doc.add_paragraph("If 4B works and the laptop has enough GPU/RAM, try 8B:")
    add_code(doc, 'huggingface-cli download Qwen/Qwen3-VL-8B-Instruct --local-dir ".\\models\\Qwen3-VL-8B-Instruct"')

    doc.add_heading("10. Run Extraction With Local Qwen", level=2)
    doc.add_paragraph("Run the 4B model first:")
    add_code(doc, 'python .\\extract_pid_qwen_local.py `\n  --input ".\\pids\\DOC-01063_PID.pdf" `\n  --page 1 `\n  --context-dir ".\\context" `\n  --model ".\\models\\Qwen3-VL-4B-Instruct" `\n  --mode full-page `\n  --output ".\\output\\local_qwen_4b.json"')
    doc.add_paragraph("If 4B works, test the 8B model:")
    add_code(doc, 'python .\\extract_pid_qwen_local.py `\n  --input ".\\pids\\DOC-01063_PID.pdf" `\n  --page 1 `\n  --context-dir ".\\context" `\n  --model ".\\models\\Qwen3-VL-8B-Instruct" `\n  --mode full-page `\n  --output ".\\output\\local_qwen_8b.json"')
    doc.add_paragraph("Only after full-page works, try the heavier tile mode:")
    add_code(doc, 'python .\\extract_pid_qwen_local.py `\n  --input ".\\pids\\DOC-01063_PID.pdf" `\n  --page 1 `\n  --context-dir ".\\context" `\n  --model ".\\models\\Qwen3-VL-4B-Instruct" `\n  --mode high-precision `\n  --output ".\\output\\local_qwen_4b_tiles.json"')

    doc.add_heading("What The Script Does", level=1)
    add_bullet(doc, "Opens the selected P&ID PDF or image.")
    add_bullet(doc, "Renders the selected PDF page into a high-resolution image.")
    add_bullet(doc, "Optionally creates a 3x3 grid of zoom tiles.")
    add_bullet(doc, "Reads ExtractIQ context documents from llm-lab\\context.")
    add_bullet(doc, "Loads Qwen locally through Transformers.")
    add_bullet(doc, "Asks Qwen to return ExtractIQ-style JSON.")
    add_bullet(doc, "Writes the output JSON into llm-lab\\output.")

    doc.add_heading("Output To Send Back", level=1)
    doc.add_paragraph("Send the generated JSON file back for review. Typical first output:")
    add_code(doc, ".\\output\\local_qwen_4b.json")

    doc.add_heading("Troubleshooting Notes", level=1)
    add_bullet(doc, "If Qwen download fails, check internet access and Hugging Face availability.")
    add_bullet(doc, "If CUDA/GPU fails, run nvidia-smi and reinstall the NVIDIA driver or PyTorch CUDA wheel.")
    add_bullet(doc, "If the laptop runs out of memory, use Qwen3-VL-4B, mode full-page, and reduce max-new-tokens.")
    add_bullet(doc, "If JSON is malformed, still save the raw output and send it back for prompt/schema tuning.")

    footer = section.footer.paragraphs[0]
    footer.text = "ExtractIQ Qwen Laptop Setup Guide"
    footer.runs[0].font.size = Pt(9)
    footer.runs[0].font.color.rgb = RGBColor.from_string("64748B")

    doc.save(OUT)
    print(OUT)


if __name__ == "__main__":
    main()

