const crypto = require('crypto');

const SB_URL = 'https://supabase.co';
const SB_KEY = (process.env.SB_KEY || '').trim();

const sbHeaders = {
  'apikey': SB_KEY,
  'Accept': 'application/json',
  'Content-Type': 'application/json'
};

function verifyTelegram(initData) {
  if (!initData) return null;
  const p = new URLSearchParams(initData);
  const hash = p.get('hash');
  if (!hash) return null;
  p.delete('hash');
  const str = Array.from(p.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const key = crypto.createHmac('sha256', 'WebAppData').update(process.env.BOT_TOKEN || '').digest();
  if (crypto.createHmac('sha256', key).update(str).digest('hex') !== hash) return null;
  return p.get('user') ? JSON.parse(p.get('user')) : null;
}

module.exports = async function handler(req, res) {
  try {
    if (!SB_KEY) return res.status(500).json({ error: 'Добавьте переменную SB_KEY в настройки Vercel' });

        if (req.method === 'GET' && req.query.action === 'lots') {
      const r = await fetch(`${SB_URL}?select=*&order=id.desc`, {
        headers: { 'apikey': SB_KEY }
      });
      const text = await r.text();
      if (!r.ok) {
        const srv = r.headers.get('server') || '';
        const ct = r.headers.get('content-type') || '';
        return res.status(r.status).json({ error: `406 от [${srv}] (${ct}): ${text.slice(0, 80)}` });
      }
      return res.status(200).json(JSON.parse(text));
    }


    if (req.method === 'DELETE') {
      const id = req.query.id;
      const user = verifyTelegram(req.headers['x-telegram-init-data'] || '');
      if (!user) return res.status(401).json({ error: 'Откройте внутри Telegram' });

      const r = await fetch(`${SB_URL}?id=eq.${encodeURIComponent(id)}&owner_id=eq.${encodeURIComponent(String(user.id))}`, {
        method: 'DELETE',
        headers: { ...sbHeaders, 'Prefer': 'return=representation' }
      });
      const text = await r.text();
      if (!r.ok) return res.status(r.status).json({ error: `Ошибка удаления (${r.status}): ${text.slice(0, 100)}` });
      return res.status(200).json({ success: true });
    }

    if (req.method === 'POST') {
      const { initData, wallet, nftAddress, type, name, price, mode } = req.body;
      const user = verifyTelegram(initData);
      if (!user) return res.status(401).json({ error: 'Откройте внутри Telegram' });

      const tonRes = await fetch(`https://tonapi.io{encodeURIComponent(wallet)}/nfts?limit=1000`, {
        headers: { 'Accept': 'application/json' }
      });
      if (!tonRes.ok) return res.status(400).json({ error: 'Ошибка проверки кошелька' });
      const tonData = await tonRes.json();
      if (!(tonData.nft_items || []).some(i => i.address === nftAddress)) {
        return res.status(403).json({ error: 'Этот актив не найден на вашем кошельке!' });
      }

      const sbRes = await fetch(SB_URL, {
        method: 'POST',
        headers: { ...sbHeaders, 'Prefer': 'return=representation' },
        body: JSON.stringify({
          type, name, price, mode,
          owner_id: String(user.id),
          seller_name: user.username ? '@' + user.username : (user.first_name || 'Продавец')
        })
      });
      const text = await sbRes.text();
      if (!sbRes.ok) return res.status(500).json({ error: `Ошибка записи (${sbRes.status}): ${text.slice(0, 100)}` });
      return res.status(200).json({ success: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};
