const crypto = require('crypto');

const KV_URL = (process.env.STORAGE_REST_API_URL || process.env.KV_REST_API_URL || '').trim();
const KV_TOKEN = (process.env.STORAGE_REST_API_TOKEN || process.env.KV_REST_API_TOKEN || '').trim();
const BOT_TOKEN = (process.env.BOT_TOKEN || '').replace(/[^\x21-\x7E]/g, '');
const TG_API = ['https:', '', 'api.telegram.org', 'bot' + BOT_TOKEN, ''].join('/');
const TON_API = ['https:', '', 'tonapi.io', 'v2', 'accounts', ''].join('/');

function verifyTelegram(initData, userUnsafe) {
  if (initData) {
    const p = new URLSearchParams(initData);
    const hash = p.get('hash');
    if (hash && BOT_TOKEN) {
      p.delete('hash');
      const str = Array.from(p.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
      const key = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
      if (crypto.createHmac('sha256', key).update(str).digest('hex') !== hash) {
        return p.get('user') ? JSON.parse(p.get('user')) : null;
      }
    }
  }
  if (userUnsafe && userUnsafe.id) return userUnsafe;
  return null;
}

async function sendBotMsg(chatId, text) {
  if (!BOT_TOKEN || !chatId || chatId === 'guest') return;
  try {
    await fetch(TG_API + 'sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' })
    });
  } catch (e) {}
}

async function fetchWalletNFTs(wallet) {
  if (!wallet) return [];
  try {
    const r = await fetch(TON_API + encodeURIComponent(wallet) + '/nfts?limit=1000', {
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
  const r = await fetch(KV_URL + '/get/palisadnik_lots', { headers: { Authorization: 'Bearer ' + KV_TOKEN } });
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
    if (req.method === 'POST' && req.query.action === 'bid') {
      const { initData, userUnsafe, lotId, amount } = req.body;
      const bidder = verifyTelegram(initData, userUnsafe);
      if (!bidder) return res.status(401).json({ error: 'Откройте внутри Telegram' });
      const bidVal = parseFloat(amount);
      const lots = await getLots();
      const idx = lots.findIndex(l => String(l.id) === String(lotId));
      if (idx === -1) return res.status(404).json({ error: 'Лот не найден' });
      const lot = lots[idx];
      if (lot.mode !== 'auction' || lot.closed) return res.status(400).json({ error: 'Аукцион закрыт' });
      if (String(lot.owner_id) === String(bidder.id)) return res.status(400).json({ error: 'Нельзя ставить на свой лот' });
      if (!bidVal || bidVal <= Number(lot.price)) return res.status(400).json({ error: 'Ставка должна быть выше ' + lot.price + ' TON' });

      const prevBidderId = lot.top_bidder_id;
      const bidderTag = bidder.username ? '@' + bidder.username : (bidder.first_name || 'Участник');
      const nowTime = new Date().toLocaleTimeString('ru-RU', { timeZone: 'Europe/Minsk', hour: '2-digit', minute: '2-digit' });

      if (!Array.isArray(lot.bids)) lot.bids = [];
      lot.bids.unshift({ user: bidderTag, amount: bidVal, time: nowTime });
      lot.price = bidVal;
      lot.top_bidder_id = String(bidder.id);
      lot.top_bidder_name = bidderTag;
      await saveLots(lots);

      await sendBotMsg(lot.owner_id, `🔥 <b>Новая ставка на ваш лот ${lot.name}!</b>\nСумма: <b>${bidVal} TON</b>\nЛидер: ${bidderTag}`);
      if (prevBidderId && prevBidderId !== String(bidder.id)) {
        await sendBotMsg(prevBidderId, `⚠️ <b>Вашу ставку на лот ${lot.name} перебили!</b>\nНовая ставка: <b>${bidVal} TON</b>`);
      }
      return res.status(200).json({ success: true });
    }
    if (req.method === 'POST' && req.query.action === 'finish-auction') {
      const { initData, userUnsafe, lotId } = req.body;
      const user = verifyTelegram(initData, userUnsafe);
      if (!user) return res.status(401).json({ error: 'Откройте внутри Telegram' });
      const lots = await getLots();
      const idx = lots.findIndex(l => String(l.id) === String(lotId) && String(l.owner_id) === String(user.id));
      if (idx === -1) return res.status(404).json({ error: 'Лот не найден' });
      const lot = lots[idx];
      if (!lot.top_bidder_id) return res.status(400).json({ error: 'Пока нет ни одной ставки' });
      lot.closed = true;
      await saveLots(lots);
      await sendBotMsg(lot.top_bidder_id, `🏆 <b>Вы победили в аукционе за ${lot.name}!</b>\nФинальная ставка: <b>${lot.price} TON</b>. Зайдите в Palisadnik, чтобы оплатить лот.`);
      return res.status(200).json({ success: true });
    }
    if (req.method === 'POST' && req.query.action === 'notify') {
      const { initData, userUnsafe, lotId, actionType } = req.body;
      const buyer = verifyTelegram(initData, userUnsafe);
      if (!buyer) return res.status(401).json({ error: 'Откройте внутри Telegram' });
      const lots = await getLots();
      const lot = lots.find(l => String(l.id) === String(lotId));
      if (!lot) return res.status(404).json({ error: 'Лот уже снят' });
      const buyerTag = buyer.username ? '@' + buyer.username : (buyer.first_name || 'Покупатель');
      const msg = actionType === 'swap'
        ? `🔄 <b>Новое предложение обмена!</b>\nЛот: <b>${lot.name}</b>\nОт: ${buyerTag}`
        : `💎 <b>Заявка на покупку лота ${lot.name} (${lot.price} TON)!</b>\nПокупатель: ${buyerTag}`;
      await sendBotMsg(lot.owner_id, msg);
      return res.status(200).json({ success: true });
    }
    if (req.method === 'POST') {
      const { initData, userUnsafe, wallet, nftAddress, type, name, price, mode } = req.body;
      const user = verifyTelegram(initData, userUnsafe);
      if (!user) return res.status(401).json({ error: 'Откройте внутри Telegram' });
      let finalName = name, finalType = type;
      if (nftAddress === 'tg_username') {
        if (!user.username) return res.status(400).json({ error: 'В профиле Telegram не задан @username!' });
        finalName = '@' + user.username; finalType = 'TG Username';
      } else if (nftAddress === 'tg_channel') {
        if (!BOT_TOKEN) return res.status(500).json({ error: 'BOT_TOKEN пустой' });
        const cleanUser = '@' + String(name || '').replace(/^@/, '').trim();
        if (cleanUser.length < 4) return res.status(400).json({ error: 'Введите @username канала' });
        const chatRes = await fetch(TG_API + 'getChatMember?chat_id=' + encodeURIComponent(cleanUser) + '&user_id=' + user.id);
        const chatData = await chatRes.json();
        if (!chatData.ok || chatData.result.status !== 'creator') {
          return res.status(403).json({ error: 'Добавьте бота в админы канала ' + cleanUser + ', чтобы подтвердить права!' });
        }
        finalName = cleanUser; finalType = 'Channel @username';
      } else {
        const items = await fetchWalletNFTs(wallet);
        if (!items.some(i => i.address === nftAddress)) return res.status(403).json({ error: 'Актив не найден на кошельке!' });
      }
      const lots = await getLots();
      if (lots.some(l => l.name.toLowerCase() === finalName.toLowerCase() && l.mode === mode && !l.closed)) {
        return res.status(400).json({ error: 'Этот лот уже выставлен!' });
      }
      lots.unshift({
        id: Date.now(), type: finalType, name: finalName, price, mode, bids: [],
        seller_wallet: wallet || '', owner_id: String(user.id),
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
