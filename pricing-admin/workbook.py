"""Read Excel source cells and formulas without modifying or recalculating the workbook."""
import json
import re
import sys
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

BOOK = Path(__file__).resolve().parent.parent / 'pricing' / 'TXTUR Full Catalog Pricing - Roll Catalog.xlsx'
NS = {'m': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
RID = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id'


def index_of_column(letters):
    index = 0
    for letter in letters:
        index = index * 26 + ord(letter) - 64
    return index


def sheet_index(zip_file):
    workbook = ET.fromstring(zip_file.read('xl/workbook.xml'))
    relations = ET.fromstring(zip_file.read('xl/_rels/workbook.xml.rels'))
    paths = {entry.attrib['Id']: entry.attrib['Target'] for entry in relations}
    sheets = []
    for sheet in workbook.findall('.//m:sheet', NS):
        path = paths[sheet.attrib[RID]]
        path = path[1:] if path.startswith('/') else 'xl/' + path
        sheets.append((sheet.attrib['name'], path))
    return sheets


def text_value(node):
    return ''.join(part.text or '' for part in node.findall('.//m:t', NS))


def window(sheet_number, first_row, first_column, whole=False):
    with ZipFile(BOOK) as book:
        sheets = sheet_index(book)
        if not 0 <= sheet_number < len(sheets):
            raise ValueError('Sheet unavailable')
        if 'xl/sharedStrings.xml' in book.namelist():
            strings = [text_value(item) for item in ET.fromstring(book.read('xl/sharedStrings.xml')).findall('m:si', NS)]
        else:
            strings = []
        name, path = sheets[sheet_number]
        tree = ET.fromstring(book.read(path))
        rows, cols, cells = 1, 1, {}
        for cell in tree.findall('.//m:sheetData/m:row/m:c', NS):
            coordinate = cell.attrib.get('r', '')
            match = re.fullmatch(r'([A-Z]+)([0-9]+)', coordinate)
            if not match:
                continue
            column, row = index_of_column(match[1]), int(match[2])
            value, formula = cell.find('m:v', NS), cell.find('m:f', NS)
            kind = cell.attrib.get('t')
            if value is None and formula is None and kind != 'inlineStr':
                continue
            rows, cols = max(rows, row), max(cols, column)
            if not whole and not (first_row <= row < first_row + 40 and first_column <= column < first_column + 12):
                continue
            raw = value.text if value is not None else None
            if kind == 's' and raw is not None:
                raw = strings[int(raw)]
            elif kind == 'inlineStr':
                raw = text_value(cell)
            cells[coordinate] = {'value': raw, 'formula': (formula.text or ('Shared formula ' + formula.attrib.get('si', '') if formula.attrib.get('t') == 'shared' else 'Formula stored in workbook')) if formula is not None else None}
        return {'sheets': [name for name, _ in sheets], 'name': name, 'rows': rows, 'columns': cols, 'cells': cells}


if __name__ == '__main__':
    sheet, row, column = map(int, sys.argv[1:4])
    print(json.dumps(window(sheet, max(row, 1), max(column, 1), '--whole' in sys.argv), ensure_ascii=False))
