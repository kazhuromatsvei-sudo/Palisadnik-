const crypto = require('crypto');

const KV_URL = (process.env.STORAGE_REST_API_URL || process.env.KV_REST_API_URL || '').trim();
const KV_TOKEN = (process.env.STORAGE_REST_API_TOKEN || process.env.KV_REST_API_TOKEN || '').trim();
const BOT_TOKEN = (process.env.BOT_TOKEN || '').replace(/[^\x21-\x7E]/g, '');

function verifyTelegram(initData, userUnsafe) {
  if (initData) {
    const p = new URLSearchParams(initData);
    const hash = p.get('hash');
    if (hash && BOT_TOKEN) {
      p.delete('hash');
      const str = Array.from(p.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
      const key = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
      if (crypto.createHmac('sha256', key).update(str).digest('hex') === hash) {
        return p.get('user') ? JSON.parse(p.get('user')) : null;
      }
    }
  }
  if (userUnsafe && userUnsafe.id) return userUnsafe;
  return null;
}

async function sendBotMsg(chatId, text) {
  if (!BOT_TOKEN || !chatId) return;
  try {
    const url = 'https://' + 'api.telegram.org' + '/bot' + BOT_TOKEN + '/sendMessage';
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' })
    });
  } catch (e) {}
}

async function fetchWalletNFTs(wallet) {
  if (!wallet) return [];
  try {
    const r = await fetch('https://' + 'tonapi.io/v2/accounts/' + encodeURIComponent(wallet) + '/nfts?limit=1000', {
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
  return [];
}

async function getLots() {
  const r = await fetch(KV_URL + '/get/palisadnik_lots', {
    headers: { Authorization: 'Bearer ' + KV_TOKEN }
  });
  const data = await r.json();
  let val = data.result;
  if (typeof val === 'string') { try { val = JSON.parse(val); } catch (e) { val = []; } }
  if (typeof val === 'string') { try { val = JSON.parse(val); } catch (e) { val = []; } }
  return Array.isArray(val) ? val : [];
}

async function saveLots(lots) {
  await fetch(KV_URL + '/set/palisadnik_lots', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + KV_TOKEN, 'Content-Type': 'text/plain' },
    body: JSON.stringify(lots)
  });
}

module.exports = async function handler(req, res) {
  try {
    if (req.method === 'GET' && req.query.action === 'nfts') {
      return res.status(200).json({ nft_items: await fetchWalletNFTs(req.query.wallet || '') });
    }

    if (req.method === 'GET' && req.query.action === 'lots') {
      return res.status(200).json(await getLots());
    }

    if (req.method === 'DELETE') {
      const id = String(req.query.id);
      const userId = String(req.headers['x-user-id'] || '');
      const user = verifyTelegram(req.headers['x-telegram-init-data'] || '', userId ? { id: userId } : null);
      if (!user) return res.status(401).json({ error: 'Откройте внутри Telegram' });

      const lots = await getLots();
      await saveLots(lots.filter(l => !(String(l.id) === id && String(l.owner_id) === String(user.id))));
      return res.status(200).json({ success: true });
    }

    if (req.method === 'PATCH') {
      const { initData, userUnsafe, id, price } = req.body;
      const user = verifyTelegram(initData, userUnsafe);
      if (!user) return res.status(401).json({ error: 'Откройте внутри Telegram' });
      const newPrice = parseFloat(price);
      if (!newPrice || newPrice <= 0) return res.status(400).json({ error: 'Укажите корректную цену' });

      const lots = await getLots();
      const idx = lots.findIndex(l => String(l.id) === String(id) && String(l.owner_id) === String(user.id));
      if (idx === -1) return res.status(404).json({ error: 'Лот не найден' });
      lots[idx].price = newPrice;
      await saveLots(lots);
      return res.status(200).json({ success: true });
    }

    if (req.method === 'POST' && req.query.action === 'notify') {
      const { initData, userUnsafe, lotId, actionType } = req.body;
      const buyer = verifyTelegram(initData, userUnsafe);
      if (!buyer) return res.status(401).json({ error: 'Откройте внутри Telegram' });

      const lots = await getLots();
      const lot = lots.find(l => String(l.id) === String(lotId));
      if (!lot) return res.status(404).json({ error: 'Лот уже снят с продажи' });

      const buyerTag = buyer.username ? '@' + buyer.username : (buyer.first_name || 'Покупатель');
      const msg = actionType === 'swap'
        ? `🔄 <b>Новое предложение обмена в Palisadnik!</b>\nЛот: <b>${lot.name}</b>\nПокупатель: ${buyerTag} (ID: <code>${buyer.id}</code>)`
        : `💎 <b>Интерес к покупке вашего лота в Palisadnik!</b>\nЛот: <b>${lot.name}</b> (${lot.price} TON)\nПокупатель: ${buyerTag} (ID: <code>${buyer.id}</code>)`;
      await sendBotMsg(lot.owner_id, msg);
      return res.status(200).json({ success: true });
    }

    if (req.method === 'POST') {
      const { initData, userUnsafe, wallet, nftAddress, type, name, price, mode } = req.body;
      const user = verifyTelegram(initData, userUnsafe);
      if (!user) return res.status(401).json({ error: 'Откройте внутри Telegram' });

      let finalName = name;
      let finalType = type;

      if (nftAddress === 'tg_username') {
        if (!user.username) return res.status(400).json({ error: 'У вашего аккаунта не задан @username в настройках Telegram!' });
        finalName = '@' + user.username;
        finalType = 'TG Username';
      } else if (nftAddress === 'tg_channel') {
        if (!BOT_TOKEN) return res.status(500).json({ error: 'BOT_TOKEN пустой в настройках Vercel' });
        const cleanUser = '@' + String(name || '').replace(/^@/, '').trim();
        if (cleanUser.length < 4) return res.status(400).json({ error: 'Введите корректный @username канала!' });
        const tgUrl = 'https://' + 'api.telegram.org' + '/bot' + BOT_TOKEN + '/getChatMember?chat_id=' + encodeURIComponent(cleanUser) + '&user_id=' + user.id;
        const chatRes = await fetch(tgUrl);
        const chatData = await chatRes.json();
        if (!chatData.ok || chatData.result.status !== 'creator') {
          return res.status(403).json({ error: 'Добавьте бота в админы канала ' + cleanUser + ', чтобы подтвердить, что вы создатель!' });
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
      if (lots.some(l => l.name.toLowerCase() === finalName.toLowerCase() && l.mode === mode)) {
        return res.status(400).json({ error: 'Этот лот уже выставлен на витрине!' });
      }

      lots.unshift({
        id: Date.now(),
        type: finalType,
        name: finalName,
        price,
        mode,
        seller_wallet: wallet || '',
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
