const crypto = require('crypto');

const KV_URL = process.env.STORAGE_REST_API_URL || process.env.KV_REST_API_URL;
const KV_TOKEN = process.env.STORAGE_REST_API_TOKEN || process.env.KV_REST_API_TOKEN;
const BOT_TOKEN = process.env.BOT_TOKEN || '';

function verifyTelegram(initData) {
  if (!initData) return null;
  const p = new URLSearchParams(initData);
  const hash = p.get('hash');
  if (!hash) return null;
  p.delete('hash');
  const str = Array.from(p.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const key = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  if (crypto.createHmac('sha256', key).update(str).digest('hex') !== hash) return null;
  return p.get('user') ? JSON.parse(p.get('user')) : null;
}

async function fetchWalletNFTs(wallet) {
  try {
    const r = await fetch(`https://tonapi.io{encodeURIComponent(wallet)}/nfts?limit=1000`, {
      headers: { 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0' }
    });
    if (r.ok) {
      const data = await r.json();
      return (data.nft_items || []).map(n => ({
        address: n.address,
        colName: (n.collection && n.collection.name) || 'NFT Asset',
        itemName: (n.metadata && n.metadata.name) || n.address.slice(0, 8) + '...'
      }));
    }
  } catch (e) {}

  const r2 = await fetch(`https://toncenter.com{encodeURIComponent(wallet)}&limit=100`, {
    headers: { 'Accept': 'application/json' }
  });
  if (!r2.ok) return [];
  const d2 = await r2.json();
  const meta = d2.metadata || {};
  return (d2.nft_items || []).map(n => {
    const m = (meta[n.address] && meta[n.address].token_info && meta[n.address].token_info[0]) || {};
    const c = (n.collection_address && meta[n.collection_address] && meta[n.collection_address].token_info && meta[n.collection_address].token_info[0]) || {};
    return {
      address: n.address,
      colName: c.name || 'NFT Asset',
      itemName: m.name || n.address.slice(0, 8) + '...'
    };
  });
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
      const items = await fetchWalletNFTs(req.query.wallet || '');
      return res.status(200).json({ nft_items: items });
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

      let finalName = name;
      let finalType = type;

      if (nftAddress === 'tg_username') {
        if (!user.username || name !== '@' + user.username) {
          return res.status(403).json({ error: 'Этот @username не принадлежит вашему аккаунту!' });
        }
      } else if (nftAddress === 'tg_channel') {
        const cleanUser = '@' + name.replace(/^@/, '').trim();
        const chatRes = await fetch(`https://telegram.org{BOT_TOKEN}/getChatMember?chat_id=${encodeURIComponent(cleanUser)}&user_id=${user.id}`);
        const chatData = await chatRes.json();
        if (!chatData.ok || chatData.result.status !== 'creator') {
          return res.status(403).json({ error: 'Добавьте бота в админы канала ' + cleanUser + ', чтобы подтвердить, что вы владелец!' });
        }
        finalName = cleanUser;
        finalType = 'Channel @username';
      } else {
        const items = await fetchWalletNFTs(wallet);
        if (!items.some(i => i.address === nftAddress)) {
          return res.status(403).json({ error: 'Этот актив не найден на вашем кошельке!' });
        }
      }

      const lots = await getLots();
      lots.unshift({
        id: Date.now(),
        type: finalType,
        name: finalName,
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
