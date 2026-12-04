const crypto = require('crypto');

const SB_URL = 'https://supabase.co';
const SB_KEY = 'sb_publishable_D4Iz9iaYzbkp84HQRLvuvg_TcLLVQ_C';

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
    if (req.method === 'GET' && req.query.action === 'lots') {
      const r = await fetch(`${SB_URL}?select=*&order=id.desc`, {
        headers: { 'apikey': SB_KEY, 'Accept': 'application/json', 'User-Agent': 'PalisadnikApp/1.0' }
      });
      const text = await r.text();
      try {
        return res.status(r.status).json(JSON.parse(text));
      } catch (e) {
        return res.status(502).json({ error: `Supabase HTML (${r.status}): ${text.replace(/<[^>]+>/g, ' ').trim().slice(0, 100)}` });
      }
    }

    if (req.method === 'DELETE') {
      const id = req.query.id;
      const user = verifyTelegram(req.headers['x-telegram-init-data'] || '');
      if (!user) return res.status(401).json({ error: 'Откройте внутри Telegram' });

      const r = await fetch(`${SB_URL}?id=eq.${encodeURIComponent(id)}&owner_id=eq.${encodeURIComponent(String(user.id))}`, {
        method: 'DELETE',
        headers: { 'apikey': SB_KEY, 'Accept': 'application/json', 'Prefer': 'return=representation' }
      });
      if (!r.ok) return res.status(r.status).json({ error: 'Ошибка БД: ' + r.status });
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
        headers: {
          'apikey': SB_KEY,
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'Prefer': 'return=representation'
        },
        body: JSON.stringify({
          type, name, price, mode,
          owner_id: String(user.id),
          seller_name: user.username ? '@' + user.username : (user.first_name || 'Продавец')
        })
      });
      if (!sbRes.ok) return res.status(500).json({ error: 'Ошибка БД: ' + sbRes.status });
      return res.status(200).json({ success: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};
