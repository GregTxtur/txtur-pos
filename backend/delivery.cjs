
// The local preview spawns a new process per request, so checkout rechecks the route.
function deliveryFee(seconds) {
  if (seconds <= 45 * 60) return 95;
  if (seconds <= 180 * 60) return 295;
  if (seconds <= 300 * 60) return 495;
  return null;
}

async function priceDelivery(input, request = fetch) {
  const address = Object.fromEntries(['street','city','state','zip'].map(key =>
    [key, String(input?.[key] ?? '').trim()]));
  if (!/^\d+\s.{2,120}$/.test(address.street) || !address.city || address.city.length > 80 ||
      !/^[A-Z]{2}$/i.test(address.state) || !/^\d{5}$/.test(address.zip)) {
    throw Error('Enter a complete US street address and five-digit ZIP code.');
  }
  address.state = address.state.toUpperCase();
  const query = new URLSearchParams({...address, benchmark:'Public_AR_Current', format:'json'});
  try {
    const response = await request('https://geocoding.geo.census.gov/geocoder/locations/address?' + query, {signal:AbortSignal.timeout(10000)});
    const match = (await response.json()).result?.addressMatches?.[0];
    if (!match || match.addressComponents?.zip !== address.zip ||
        match.addressComponents?.state !== address.state) {
      throw Error('ADDRESS');
    }
    const {x,y} = match.coordinates;
    const origin = process.env.TXTUR_DELIVERY_ORIGIN || '-79.940,37.270';
    const route = await request('https://routing.openstreetmap.de/routed-car/route/v1/driving/' +
      origin + ';' + x + ',' + y + '?overview=false', {signal:AbortSignal.timeout(10000)});
    const seconds = (await route.json()).routes?.[0]?.duration;
    if (!Number.isFinite(seconds) || seconds < 0) throw Error('ROUTE');
    // Keep the established Richmond tier even if the route runs slightly over three hours.
    const fee = address.state === 'VA' && match.addressComponents.city?.toUpperCase() === 'RICHMOND'
      ? 295 : deliveryFee(seconds);
    return {address, fee};
  } catch (error) {
    if (error.message === 'ADDRESS') throw Error('We couldn’t match that address. Check the street and ZIP code.');
    throw Error('We couldn’t calculate a driving route. Please try again.');
  }
}

module.exports = {deliveryFee, priceDelivery};
