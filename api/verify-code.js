export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'METHOD_NOT_ALLOWED' });
  }

  const { request_id, code } = req.body || {};
  if (typeof request_id !== 'string' || !request_id || typeof code !== 'string' || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: 'CODE_INVALID' });
  }

  const token = process.env.TELEGRAM_GATEWAY_TOKEN;
  if (!token) {
    console.error('Config error: TELEGRAM_GATEWAY_TOKEN is missing');
    return res.status(500).json({ error: 'SERVER_CONFIGURATION_ERROR' });
  }

  try {
    const response = await fetch('https://gatewayapi.telegram.org/checkVerificationStatus', {
      method: 'POST',
      signal: AbortSignal.timeout(8000),
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ request_id, code })
    });
    const data = await response.json();

    if (!data.ok) {
      console.warn('Telegram Gateway refused the request');
      return res.status(400).json({ error: data.error || 'GATEWAY_ERROR' });
    }

    const status = data.result?.verification_status?.status;
    if (status === 'code_valid') return res.status(200).json({ success: true });
    if (status === 'code_invalid') return res.status(400).json({ error: 'CODE_INVALID' });
    return res.status(400).json({ error: status || 'CODE_NOT_VERIFIED' });
  } catch (error) {
    console.error('Verification API error:', error);
    return res.status(500).json({ error: 'INTERNAL_SERVER_ERROR' });
  }
}
