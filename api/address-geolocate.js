export default async function handler(req, res) {
  if (!['GET','POST'].includes(req.method)) return res.status(405).json({ error: 'METHOD_NOT_ALLOWED' });
  const coordinates = req.method === 'POST' ? req.body : req.query;
  const lat = Number(coordinates?.lat), lon = Number(coordinates?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < 55.65 || lat > 55.95 || lon < 38.8 || lon > 39.2) return res.status(400).json({ error: 'OUTSIDE_AREA' });
  const token = process.env.DADATA_API_KEY;
  if (!token) return res.status(503).json({ error: 'ADDRESS_SERVICE_NOT_CONFIGURED' });
  try {
    const response = await fetch('https://suggestions.dadata.ru/suggestions/api/4_1/rs/geolocate/address', {
      method: 'POST',
      signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', Authorization: `Token ${token}` },
      body: JSON.stringify({ lat, lon, radius_meters: 50, count: 10 })
    });
    if (!response.ok) return res.status(502).json({ error: 'ADDRESS_SERVICE_ERROR' });
    const data = await response.json();
    const item = (data.suggestions || []).find(item => {
      const d = item.data || {};
      return d.region === 'Московская' && d.city === 'Орехово-Зуево' && !d.settlement && !!d.street && !!d.house;
    });
    if (!item) return res.status(200).json({ address: null });
    return res.status(200).json({ address: item.value, lat: Number(item.data.geo_lat), lon: Number(item.data.geo_lon) });
  } catch (error) {
    console.error('Address geolocation failed', error);
    return res.status(502).json({ error: 'ADDRESS_SERVICE_ERROR' });
  }
}
