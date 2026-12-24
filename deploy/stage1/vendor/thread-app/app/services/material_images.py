"""Resolve exact Spec material IDs to the canonical existing swatch artwork."""
import json
import mimetypes
from pathlib import Path
import unicodedata
import re

LIBRARIES = {
    'fabric': ('Crypton', 'swatches.json', 'fabrics'),
    'burch': ('Burch', 'burch-swatches.json', 'burch'),
    'leather': ('Moore & Giles', 'leathers.json', 'leathers'),
    'carroll': ('Carroll Leather', 'carroll-swatches.json', 'carroll'),
}


def identity(vendor, pattern, color):
    return tuple(re.sub(r'[^a-z0-9]', '', unicodedata.normalize('NFKD', str(value or '').casefold()))
                 for value in (vendor, pattern, color))


class MaterialImages:
    def __init__(self, config):
        self.root = Path(config).resolve()
        self.by_identity = {}
        self.by_id = {}
        ids = json.loads((self.root/'material-ids.json').read_text())
        for library, (vendor, manifest, folder) in LIBRARIES.items():
            for swatch in json.loads((self.root/manifest).read_text()):
                material_id = ids[library][swatch['file']]
                path = (self.root/folder/swatch['file']).resolve()
                if not path.is_relative_to(self.root/folder):
                    raise ValueError('Material artwork is outside the catalog.')
                key = identity(vendor, swatch['pattern'], swatch['color'])
                if key in self.by_identity or material_id in self.by_id:
                    raise ValueError('Ambiguous material identity.')
                material = {'id':material_id,'path':path,'filename':f'{material_id}{path.suffix.lower()}'}
                self.by_identity[key]=material
                self.by_id[material_id]=material
        for vendor, pattern, color, canonical_pattern, canonical_color in json.loads((self.root/'material-inventory-aliases.json').read_text()):
            key=identity(vendor,pattern,color)
            material=self.by_identity[identity(vendor,canonical_pattern,canonical_color)]
            if key in self.by_identity and self.by_identity[key]!=material:
                raise ValueError('Material alias conflicts with catalog identity.')
            self.by_identity[key]=material

    def resolve(self, *, vendor, pattern, color, material_id=None):
        material=self.by_identity.get(identity(vendor,pattern,color))
        if not material or (material_id and material['id']!=material_id):
            return None
        return material

    def image(self, material):
        path=material['path']
        content_type=mimetypes.guess_type(path.name)[0]
        if content_type not in ('image/jpeg','image/png','image/webp'):
            raise ValueError('Unsupported material thumbnail format.')
        if path.stat().st_size>5*1024*1024:
            raise ValueError('Material thumbnail exceeds the direct upload limit.')
        return content_type, path.read_bytes()
