const crypto = require('crypto');

const KV_URL = (process.env.STORAGE_REST_API_URL || process.env.KV_REST_API_URL || '').trim();
const KV_TOKEN = (process.env.STORAGE_REST_API_TOKEN || process.env.KV_REST_API_TOKEN || '').trim();
const BOT_TOKEN = (process.env.BOT_TOKEN || '').replace(/[^\x21-\x7E]/g, '');
const TG_API = ['https:', '', 'api.telegram.org', 'bot' + BOT_TOKEN, ''].join('/');
const TON_API = ['https:', '', 'tonapi.io', 'v2', 'accounts', ''].join('/');
const CACHE_TTL_MS = 3000;
let lotsCache = { data: null, ts: 0 };

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function verifyTelegram(initData) {
  if (!initData || typeof initData !== 'string' || !BOT_TOKEN) return null;
  try {
    const p = new URLSearchParams(initData);
    const hash = p.get('hash');
    const authDate = Number(p.get('auth_date') || 0);
    if (!hash || !authDate) return null;

    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec - authDate > 86400) return null;

    p.delete('hash');
    const checkStr = Array.from(p.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => k + '=' + v)
      .join('\n');

    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
    const calcHash = crypto.createHmac('sha256', secretKey).update(checkStr).digest('hex');

    const hashBuf = Buffer.from(hash, 'hex');
    const calcBuf = Buffer.from(calcHash, 'hex');
    if (hashBuf.length !== calcBuf.length || !crypto.timingSafeEqual(hashBuf, calcBuf)) {
      return null;
    }
    const userRaw = p.get('user');
    return userRaw ? JSON.parse(userRaw) : null;
  } catch (e) {
    return null;
  }
}

async function sendBotMsg(chatId, text) {
  if (!BOT_TOKEN || !chatId || chatId === 'guest') return;
  try {
    await fetch(TG_API + 'sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true })
    });
  } catch (e) {}
}
async function fetchWalletNFTs(wallet) {
  if (!wallet || !/^[a-zA-Z0-9_-]{48}$/.test(wallet)) return [];
  try {
    const r = await fetch(TON_API + encodeURIComponent(wallet) + '/nfts?limit=1000', {
      headers: { 'Accept': 'application/json' }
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

async function getLots(bypassCache = false) {
  const now = Date.now();
  if (!bypassCache && lotsCache.data && (now - lotsCache.ts < CACHE_TTL_MS)) {
    return lotsCache.data;
  }
  const r = await fetch(KV_URL + '/get/palisadnik_lots', {
    headers: { Authorization: 'Bearer ' + KV_TOKEN }
  });
  const data = await r.json();
  let val = data.result;
  if (typeof val === 'string') { try { val = JSON.parse(val); } catch (e) { val = []; } }
  if (typeof val === 'string') { try { val = JSON.parse(val); } catch (e) { val = []; } }
  const arr = Array.isArray(val) ? val : [];
  lotsCache = { data: arr, ts: now };
  return arr;
}
async function saveLots(lots) {
  await fetch(KV_URL + '/set/palisadnik_lots', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + KV_TOKEN, 'Content-Type': 'text/plain' },
    body: JSON.stringify(lots)
  });
  lotsCache = { data: lots, ts: Date.now() };
}

async function acquireLock() {
  for (let i = 0; i < 8; i++) {
    const r = await fetch(KV_URL + '/incr/palisadnik_lock', {
      headers: { Authorization: 'Bearer ' + KV_TOKEN }
    });
    const d = await r.json();
    if (d.result === 1) {
      fetch(KV_URL + '/expire/palisadnik_lock/3', {
        headers: { Authorization: 'Bearer ' + KV_TOKEN }
      }).catch(() => {});
      return true;
    }
    await new Promise(res => setTimeout(res, 120));
  }
  return false;
}

async function releaseLock() {
  try {
    await fetch(KV_URL + '/del/palisadnik_lock', {
      headers: { Authorization: 'Bearer ' + KV_TOKEN }
    });
  } catch (e) {}
}
module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET' && req.query.action === 'nfts') {
      return res.status(200).json({ nft_items: await fetchWalletNFTs(req.query.wallet || '') });
    }

    if (req.method === 'GET' && req.query.action === 'lots') {
      const lots = await getLots(false);
      const now = Date.now();
      let changed = false;
      for (const l of lots) {
        if (l.mode === 'auction' && !l.closed && l.ends_at && now >= l.ends_at) {
          l.closed = true;
          changed = true;
          if (l.top_bidder_id) {
            sendBotMsg(l.top_bidder_id, '🏆 <b>Вы победили в аукционе за ' + escapeHtml(l.name) + '!</b>\nФинальная ставка: <b>' + l.price + ' TON</b>. Зайдите в Palisadnik для оплаты.');
          }
        }
      }
      if (changed) await saveLots(lots);
      return res.status(200).json(lots);
    }

    const initData = req.headers['x-telegram-init-data'] || (req.body && req.body.initData) || '';
    const user = verifyTelegram(initData);
    if (!user || !user.id) {
      return res.status(401).json({ error: 'Ошибка авторизации Telegram. Перезапустите приложение.' });
    }
    if (req.method === 'DELETE') {
      const id = String(req.query.id);
      if (!(await acquireLock())) return res.status(503).json({ error: 'Сервер занят, повторите' });
      try {
        const lots = await getLots(true);
        const target = lots.find(l => String(l.id) === id && String(l.owner_id) === String(user.id));
        if (!target) return res.status(404).json({ error: 'Лот не найден' });
        if (target.mode === 'auction' && target.top_bidder_id && !target.closed) {
          return res.status(400).json({ error: 'Нельзя снять активный аукцион со ставками' });
        }
        await saveLots(lots.filter(l => String(l.id) !== id));
        return res.status(200).json({ success: true });
      } finally {
        await releaseLock();
      }
    }

    if (req.method === 'PATCH') {
      const { id, price } = req.body;
      const newPrice = Number(price);
      if (!Number.isFinite(newPrice) || newPrice <= 0 || newPrice > 10000000) {
        return res.status(400).json({ error: 'Укажите корректную цену' });
      }
      if (!(await acquireLock())) return res.status(503).json({ error: 'Сервер занят, повторите' });
      try {
        const lots = await getLots(true);
        const idx = lots.findIndex(l => String(l.id) === String(id) && String(l.owner_id) === String(user.id));
        if (idx === -1) return res.status(404).json({ error: 'Лот не найден' });
        if (lots[idx].mode === 'auction') return res.status(400).json({ error: 'Цену аукциона менять нельзя' });
        lots[idx].price = +newPrice.toFixed(4);
        await saveLots(lots);
        return res.status(200).json({ success: true });
      } finally {
        await releaseLock();
      }
    }
    if (req.method === 'POST' && req.query.action === 'bid') {
      const { lotId, amount } = req.body;
      const bidVal = Number(amount);
      if (!Number.isFinite(bidVal) || bidVal <= 0 || bidVal > 10000000) {
        return res.status(400).json({ error: 'Некорректная сумма ставки' });
      }
      if (!(await acquireLock())) return res.status(503).json({ error: 'Высокая нагрузка, повторите' });
      try {
        const lots = await getLots(true);
        const idx = lots.findIndex(l => String(l.id) === String(lotId));
        if (idx === -1) return res.status(404).json({ error: 'Лот не найден' });

        const lot = lots[idx];
        const now = Date.now();
        if (lot.mode !== 'auction' || lot.closed || (lot.ends_at && now >= lot.ends_at)) {
          lot.closed = true;
          await saveLots(lots);
          return res.status(400).json({ error: 'Аукцион уже завершён' });
        }
        if (String(lot.owner_id) === String(user.id)) {
          return res.status(400).json({ error: 'Нельзя ставить на свой лот' });
        }
        const minStep = Math.max(0.1, +(Number(lot.price) * 0.05).toFixed(2));
        const minAllowed = +(Number(lot.price) + minStep).toFixed(2);
        if (bidVal < minAllowed) {
          return res.status(400).json({ error: 'Минимальная ставка: ' + minAllowed + ' TON (+5%)' });
        }
         const prevBidderId = lot.top_bidder_id;
        const bidderTag = user.username ? '@' + user.username : (user.first_name || 'Участник');
        const nowTime = new Date().toLocaleTimeString('ru-RU', { timeZone: 'Europe/Minsk', hour: '2-digit', minute: '2-digit' });

        const fiveMin = 5 * 60 * 1000;
        if (lot.ends_at && (lot.ends_at - now) < fiveMin) {
          lot.ends_at = now + fiveMin;
        }

        if (!Array.isArray(lot.bids)) lot.bids = [];
        lot.bids.unshift({ user: bidderTag, amount: +bidVal.toFixed(4), time: nowTime });
        if (lot.bids.length > 50) lot.bids.length = 50;

        lot.price = +bidVal.toFixed(4);
        lot.top_bidder_id = String(user.id);
        lot.top_bidder_name = bidderTag;
        await saveLots(lots);

        const safeName = escapeHtml(lot.name);
        const safeBidder = escapeHtml(bidderTag);
        sendBotMsg(lot.owner_id, '🔥 <b>Новая ставка на ваш лот ' + safeName + '!</b>\nСумма: <b>' + lot.price + ' TON</b>\nЛидер: ' + safeBidder);
        if (prevBidderId && prevBidderId !== String(user.id)) {
          sendBotMsg(prevBidderId, '⚠️ <b>Вашу ставку на лот ' + safeName + ' перебили!</b>\nНовая ставка: <b>' + lot.price + ' TON</b>');
        }
        return res.status(200).json({ success: true });
      } finally {
        await releaseLock();
      }
    }
    if (req.method === 'POST' && req.query.action === 'finish-auction') {
      const { lotId } = req.body;
      if (!(await acquireLock())) return res.status(503).json({ error: 'Сервер занят' });
      try {
        const lots = await getLots(true);
        const idx = lots.findIndex(l => String(l.id) === String(lotId) && String(l.owner_id) === String(user.id));
        if (idx === -1) return res.status(404).json({ error: 'Лот не найден' });
        const lot = lots[idx];
        if (!lot.top_bidder_id) return res.status(400).json({ error: 'Пока нет ни одной ставки' });
        lot.closed = true;
        await saveLots(lots);
        sendBotMsg(lot.top_bidder_id, '🏆 <b>Вы победили в аукционе за ' + escapeHtml(lot.name) + '!</b>\nФинальная ставка: <b>' + lot.price + ' TON</b>. Зайдите в Palisadnik для оплаты.');
        return res.status(200).json({ success: true });
      } finally {
        await releaseLock();
      }
    }

    if (req.method === 'POST' && req.query.action === 'notify') {
      const { lotId, actionType } = req.body;
      const lots = await getLots(false);
      const lot = lots.find(l => String(l.id) === String(lotId));
      if (!lot) return res.status(404).json({ error: 'Лот уже снят' });
      const buyerTag = escapeHtml(user.username ? '@' + user.username : (user.first_name || 'Покупатель'));
      const safeName = escapeHtml(lot.name);
      const msg = actionType === 'swap'
        ? '🔄 <b>Новое предложение обмена!</b>\nЛот: <b>' + safeName + '</b>\nОт: ' + buyerTag
        : '💎 <b>Заявка на покупку лота ' + safeName + ' (' + lot.price + ' TON)!</b>\nПокупатель: ' + buyerTag;
      await sendBotMsg(lot.owner_id, msg);
      return res.status(200).json({ success: true });
    }
        if (req.method === 'POST' && req.query.action === 'sold') {
      const { lotId, buyerWallet } = req.body;
      if (!(await acquireLock())) return res.status(503).json({ error: 'Сервер занят' });
      try {
        const lots = await getLots(true);
        const idx = lots.findIndex(l => String(l.id) === String(lotId));
        if (idx === -1) return res.status(404).json({ error: 'Лот не найден' });
        const lot = lots[idx];
        if (lot.escrow_status === 'paid' || lot.sold) return res.status(200).json({ success: true });
        lot.closed = true;
        lot.escrow_status = 'paid';
        lot.buyer_id = String(user.id);
        lot.buyer_wallet = buyerWallet || '';
        lot.buyer_name = user.username ? '@' + user.username : (user.first_name || 'Покупатель');
        lot.paid_at = Date.now();
        await saveLots(lots);
        const safeName = escapeHtml(lot.name);
        sendBotMsg(lot.owner_id, '🛡 <b>Безопасная сделка! Покупатель оплатил ' + safeName + ' (' + lot.price + ' TON) в гарант!</b>\nПокупатель: ' + escapeHtml(lot.buyer_name) + '\nКошелёк покупателя: <code>' + escapeHtml(lot.buyer_wallet) + '</code>\nПередайте актив и нажмите «Подтвердить передачу» в приложении.');
        sendBotMsg(user.id, '🛡 <b>Оплата ' + lot.price + ' TON заморожена в гаранте!</b>\nЛот: <b>' + safeName + '</b>\nОжидайте передачу актива от ' + escapeHtml(lot.seller_name) + '.');
        return res.status(200).json({ success: true });
      } finally {
        await releaseLock();
      }
    }

    if (req.method === 'POST' && req.query.action === 'verify-transfer') {
      const { lotId } = req.body;
      if (!(await acquireLock())) return res.status(503).json({ error: 'Сервер занят' });
      try {
        const lots = await getLots(true);
        const idx = lots.findIndex(l => String(l.id) === String(lotId));
        if (idx === -1) return res.status(404).json({ error: 'Сделка не найдена' });
        const lot = lots[idx];
        if (lot.escrow_status !== 'paid') return res.status(400).json({ error: 'Сделка не в статусе ожидания передачи' });

        let verified = false;
        if (lot.type === 'Channel @username') {
          const chatRes = await fetch(TG_API + 'getChatMember?chat_id=' + encodeURIComponent(lot.name) + '&user_id=' + lot.buyer_id);
          const chatData = await chatRes.json();
          if (chatData.ok && chatData.result && chatData.result.status === 'creator') verified = true;
        } else if (lot.nft_address && lot.buyer_wallet) {
          const buyerNfts = await fetchWalletNFTs(lot.buyer_wallet);
          if (buyerNfts.some(n => n.address === lot.nft_address)) verified = true;
        } else if (String(user.id) === String(lot.buyer_id)) {
          verified = true;
        }

        if (!verified) {
          return res.status(400).json({ error: 'Система ещё не видит актив у покупателя! Убедитесь, что передача завершена.' });
        }

        lot.escrow_status = 'completed';
        lot.sold = true;
        await saveLots(lots);
        const payout = +(Number(lot.price) * 0.97).toFixed(4);
        sendBotMsg(lot.owner_id, '✅ <b>Передача ' + escapeHtml(lot.name) + ' подтверждена системой!</b>\nВыплата <b>' + payout + ' TON</b> отправлена в очередь на ваш кошелёк.');
        sendBotMsg(lot.buyer_id, '🎉 <b>Сделка по ' + escapeHtml(lot.name) + ' успешно завершена!</b>');
        return res.status(200).json({ success: true });
      } finally {
        await releaseLock();
      }
    }
    if (req.method === 'POST') {
      const { wallet, nftAddress, type, name, price, mode, durationHours } = req.body;
      if (!['market', 'auction', 'swap'].includes(mode)) return res.status(400).json({ error: 'Неверный режим' });

      const numPrice = Number(price) || 0;
      if (mode !== 'swap' && (!Number.isFinite(numPrice) || numPrice <= 0 || numPrice > 10000000)) {
        return res.status(400).json({ error: 'Укажите цену > 0' });
      }
      if (mode !== 'swap' && !wallet) {
        return res.status(400).json({ error: 'Подключите TON-кошелёк для приёма оплаты' });
      }

      let finalName = String(name || '').trim().slice(0, 64);
      let finalType = String(type || 'Asset').trim().slice(0, 32);

      if (nftAddress === 'tg_username') {
        if (!user.username) return res.status(400).json({ error: 'В профиле Telegram не задан @username!' });
        finalName = '@' + user.username;
        finalType = 'TG Username';
              } else if (nftAddress === 'tg_channel') {
        if (!BOT_TOKEN) return res.status(500).json({ error: 'BOT_TOKEN пустой' });
        const cleanUser = '@' + String(name || '').replace(/^@/, '').trim();
        if (!/^@[a-zA-Z0-9_]{4,32}$/.test(cleanUser)) return res.status(400).json({ error: 'Некорректный @username канала' });
        try {
          const chatRes = await fetch(TG_API + 'getChatMember?chat_id=' + encodeURIComponent(cleanUser) + '&user_id=' + user.id);
          const chatData = await chatRes.json();
          if (!chatData.ok) {
            return res.status(403).json({ error: 'Telegram: ' + (chatData.description || 'нет доступа к каналу') });
          }
          if (chatData.result && chatData.result.status !== 'creator') {
            return res.status(403).json({ error: 'Вы не владелец канала (статус: ' + chatData.result.status + ')' });
          }
        } catch (err) {
          return res.status(403).json({ error: 'Сбой сети при проверке: ' + (err.message || '') });
        }
        finalName = cleanUser;
        finalType = 'Channel @username';
      } else {
        const items = await fetchWalletNFTs(wallet);
        const found = items.find(i => i.address === nftAddress);
        if (!found) return res.status(403).json({ error: 'Актив не найден на кошельке!' });
        finalName = found.itemName;
        finalType = found.colName;
      }

      if (!(await acquireLock())) return res.status(503).json({ error: 'Сервер занят, повторите' });
      try {
        const lots = await getLots(true);
        if (lots.some(l => l && l.name && l.name.toLowerCase() === finalName.toLowerCase() && !l.closed)) {
          return res.status(400).json({ error: 'Этот актив уже выставлен! Сначала снимите его с витрины.' });
        }
        const hrs = [6, 12, 24, 48].includes(Number(durationHours)) ? Number(durationHours) : 24;
        lots.unshift({
          id: Date.now(), type: finalType, name: finalName,
          price: mode === 'swap' ? 0 : +numPrice.toFixed(4), mode, bids: [],
          seller_wallet: wallet || '', owner_id: String(user.id),
          seller_name: user.username ? '@' + user.username : (user.first_name || 'Продавец'),
          ends_at: mode === 'auction' ? Date.now() + hrs * 3600 * 1000 : null, closed: false
        });
        await saveLots(lots);
        return res.status(200).json({ success: true });
      } finally {
        await releaseLock();
      }
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(500).json({ error: 'Ошибка: ' + (e.message || 'сбой сервера') });
  }
};
