export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { request_id, code } = req.body ?? {};

  if (!request_id || !code) {
    return res.status(400).json({
      error: 'request_id and code are required',
    });
  }

  const token = process.env.TELEGRAM_GATEWAY_TOKEN;

  if (!token) {
    console.error('TELEGRAM_GATEWAY_TOKEN is missing');
    return res.status(500).json({ error: 'Server configuration error' });
  }

  try {
    const response = await fetch(
      'https://gatewayapi.telegram.org/checkVerificationStatus',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ request_id, code }),
      },
    );

    const data = await response.json();

    if (!data.ok) {
      return res.status(400).json({ valid: false });
    }

    const status = data.result?.verification_status?.status;

    return res.status(200).json({
      valid: status === 'code_valid',
      status,
    });
  } catch (error) {
    console.error('Verification request failed:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
