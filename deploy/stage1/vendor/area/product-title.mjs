export function configuredProductTitle(item) {
  return item.deepSeat === true && !/\bdeep seat\b/i.test(item.name) ? item.name + ', Deep Seat' : item.name;
}
export function baseProductTitle(title) {
  return title.replace(/, Deep Seat$/i,'');
}
