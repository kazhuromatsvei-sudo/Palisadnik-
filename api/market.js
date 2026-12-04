import crypto from 'crypto';

// Проверка подлинности данных от Telegram Mini App с помощью BOT_TOKEN
function verifyTelegramWebAppData(telegramInitData) {
  const initData = new URLSearchParams(telegramInitData);
  const hash = initData.get('hash');
  if (!hash) return null;

  initData.delete('hash');
  const dataCheckString = Array.from(initData.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');

  const secretKey = crypto
    .createHmac('sha256', 'WebAppData')
    .update(process.env.BOT_TOKEN)
    .digest();

  const calculatedHash = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  if (calculatedHash !== hash) return null;

  const userStr = initData.get('user');
  return userStr ? JSON.parse(userStr) : null;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-telegram-init-data');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const initData = req.headers['x-telegram-init-data'];
  const user = verifyTelegramWebAppData(initData);

  if (!user) {
    return res.status(401).json({ error: 'Ошибка авторизации Telegram' });
  }

  // 1. Получение активов в собственности пользователя
  if (req.method === 'GET' && req.query.action === 'my-assets') {
    const wallet = req.query.wallet; // TON адрес кошелька, если привязан
    const assets = [];

    try {
      // Если подключён TON-кошелёк — подтягиваем все NFT, юзернеймы и номера из блокчейна
      if (wallet) {
        const tonRes = await fetch(`https://tonapi.io{wallet}/nfts?limit=100`);
        if (tonRes.ok) {
          const tonData = await tonRes.json();
          for (const item of tonData.nft_items || []) {
            assets.push({
              id: item.address,
              type: item.collection?.name || 'NFT',
              title: item.metadata?.name || 'Без названия',
              image: item.previews?.[1]?.url || item.metadata?.image || '',
              ownerWallet: wallet
            });
          }
        }
      }

      return res.status(200).json({ user, assets });
    } catch (e) {
      return res.status(500).json({ error: 'Не удалось загрузить активы' });
    }
  }

  // 2. Выставление актива на продажу
  if (req.method === 'POST' && req.query.action === 'list-item') {
    const { assetId, title, type, price, currency, wallet } = req.body;

    if (!assetId || !price || Number(price) <= 0) {
      return res.status(400).json({ error: 'Укажите корректную цену и актив' });
    }

    // Проверка владения NFT/юзернеймом перед публикацией лота
    if (wallet && assetId.includes(':')) {
      const checkRes = await fetch(`https://tonapi.io{assetId}`);
      if (checkRes.ok) {
        const nftInfo = await checkRes.json();
        if (nftInfo.owner?.address !== wallet) {
          return res.status(403).json({ error: 'Этот актив вам не принадлежит' });
        }
      }
    }

    const newListing = {
      id: Date.now().toString(),
      sellerId: user.id,
      sellerUsername: user.username || user.first_name,
      assetId,
      title,
      type,
      price: Number(price),
      currency: currency || 'TON',
      createdAt: new Date().toISOString()
    };

    return res.status(200).json({ success: true, listing: newListing });
  }

  return res.status(400).json({ error: 'Неизвестный запрос' });
}
