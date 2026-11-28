from xml.etree import ElementTree as ET
from zipfile import ZipFile


def write_docx(path, lines):
    namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    document = ET.Element(f"{{{namespace}}}document")
    body = ET.SubElement(document, f"{{{namespace}}}body")
    for line in lines:
        paragraph = ET.SubElement(body, f"{{{namespace}}}p")
        run = ET.SubElement(paragraph, f"{{{namespace}}}r")
        ET.SubElement(run, f"{{{namespace}}}t").text = line
    with ZipFile(path, "w") as archive:
        archive.writestr("word/document.xml", ET.tostring(document))
    return path
