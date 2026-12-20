export default async function handler(req, res) {
  if (!['GET','POST'].includes(req.method)) return res.status(405).json({ error: 'METHOD_NOT_ALLOWED' });
  const value = req.method === 'POST' ? req.body?.q : req.query?.q;
  const query = typeof value === 'string' ? value.trim().slice(0, 150) : '';
  if (query.length < 3) return res.status(200).json({ suggestions: [] });
  const token = process.env.DADATA_API_KEY;
  if (!token) return res.status(503).json({ error: 'ADDRESS_SERVICE_NOT_CONFIGURED' });
  try {
    const response = await fetch('https://suggestions.dadata.ru/suggestions/api/4_1/rs/suggest/address', {
      method: 'POST',
      signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'Authorization': `Token ${token}` },
      body: JSON.stringify({
        query,
        count: 15,
        locations: [{ region: 'Московская', city: 'Орехово-Зуево' }],
        restrict_value: true,
        from_bound: { value: 'street' },
        to_bound: { value: 'house' }
      })
    });
    if (!response.ok) return res.status(502).json({ error: 'ADDRESS_SERVICE_ERROR' });
    const data = await response.json();
    const suggestions = (data.suggestions || []).filter(item => {
      const d = item.data || {};
      return d.region === 'Московская' && d.city === 'Орехово-Зуево' && !d.settlement && !!d.street;
    });
    const unique = [...new Map(suggestions.map(item => [item.value, item])).values()].slice(0, 8);
    return res.status(200).json({ suggestions: unique.map(item => item.value), houses: unique.map(item => !!item.data.house), coordinates: unique.map(item => item.data.geo_lat && item.data.geo_lon ? [Number(item.data.geo_lat), Number(item.data.geo_lon)] : null) });
  } catch (error) {
    console.error('Address suggestions failed', error);
    return res.status(502).json({ error: 'ADDRESS_SERVICE_ERROR' });
  }
}
