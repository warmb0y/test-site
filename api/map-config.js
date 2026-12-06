export default function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'METHOD_NOT_ALLOWED' });
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ yandexMapsKey: process.env.YANDEX_MAPS_JS_API_KEY || null });
}
