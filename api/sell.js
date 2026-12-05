const crypto = require('crypto');

const KV_URL = process.env.STORAGE_REST_API_URL || process.env.KV_REST_API_URL;
const KV_TOKEN = process.env.STORAGE_REST_API_TOKEN || process.env.KV_REST_API_TOKEN;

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

async function getLots() {
  const r = await fetch(`${KV_URL}/get/palisadnik_lots`, {
    headers: { Authorization: `Bearer ${KV_TOKEN}` }
  });
  const data = await r.json();
  return data.result ? JSON.parse(data.result) : [];
}

async function saveLots(lots) {
  await fetch(`${KV_URL}/set/palisadnik_lots`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KV_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(JSON.stringify(lots))
  });
}

module.exports = async function handler(req, res) {
  try {
    if (req.method === 'GET' && req.query.action === 'nfts') {
      const wallet = req.query.wallet || '';
      const r = await fetch(`https://tonapi.io{encodeURIComponent(wallet)}/nfts?limit=1000`, {
        headers: { 'Accept': 'application/json' }
      });
      const data = await r.json();
      return res.status(r.status).json(data);
    }

    if (req.method === 'GET' && req.query.action === 'lots') {
      return res.status(200).json(await getLots());
    }

    if (req.method === 'DELETE') {
      const id = String(req.query.id);
      const user = verifyTelegram(req.headers['x-telegram-init-data'] || '');
      if (!user) return res.status(401).json({ error: 'Откройте внутри Telegram' });

      const lots = await getLots();
      await saveLots(lots.filter(l => !(String(l.id) === id && String(l.owner_id) === String(user.id))));
      return res.status(200).json({ success: true });
    }

    if (req.method === 'POST') {
      const { initData, wallet, nftAddress, type, name, price, mode } = req.body;
      const user = verifyTelegram(initData);
      if (!user) return res.status(401).json({ error: 'Откройте внутри Telegram' });

      if (nftAddress === 'tg_username') {
        if (!user.username || name !== '@' + user.username) {
          return res.status(403).json({ error: 'Этот @username не принадлежит вашему аккаунту!' });
        }
      } else {
        const tonRes = await fetch(`https://tonapi.io{encodeURIComponent(wallet)}/nfts?limit=1000`, {
          headers: { 'Accept': 'application/json' }
        });
        if (!tonRes.ok) return res.status(400).json({ error: 'Ошибка проверки кошелька' });
        const tonData = await tonRes.json();
        if (!(tonData.nft_items || []).some(i => i.address === nftAddress)) {
          return res.status(403).json({ error: 'Этот актив не найден на вашем кошельке!' });
        }
      }

      const lots = await getLots();
      lots.unshift({
        id: Date.now(),
        type,
        name,
        price,
        mode,
        owner_id: String(user.id),
        seller_name: user.username ? '@' + user.username : (user.first_name || 'Продавец')
      });
      await saveLots(lots);
      return res.status(200).json({ success: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};
