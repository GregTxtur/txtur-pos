export function photoImage(photo) {
  const image = document.createElement('img');
  image.className = 'product-photo';
  image.alt = '';
  if (photo) image.src = photo.src;
  image.hidden = !photo;
  return image;
}

export function photoPicker(photos, selection, change, defaultLabel) {
  if (!photos.length) return null;
  const box = document.createElement('div');
  box.className = 'product-photo-picker';
  const chosen = () => photos.find(photo => photo.id === selection) || photos[0];
  const image = photoImage(chosen());
  box.append(image);
  if (photos.length > 1) {
    const label = document.createElement('label');
    label.textContent = 'Presentation Image';
    const menu = document.createElement('select');
    menu.append(new Option(defaultLabel || 'Catalog Default', ''), ...photos.map(photo => new Option(photo.label, photo.id)));
    menu.value = photos.some(photo => photo.id === selection) ? selection : '';
    menu.onchange = () => {
      selection = menu.value;
      image.src = chosen().src;
      change(selection);
    };
    label.append(menu);
    box.append(label);
  }
  return box;
}
