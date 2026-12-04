import crypto from 'crypto';

function verifyTelegramWebAppData(telegramInitData) {
  if (!telegramInitData) return null;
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
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { initData, wallet, nftAddress, type, name, price, mode } = req.body;
  const user = verifyTelegramWebAppData(initData);

  if (!user) {
    return res.status(401).json({ error: 'Ошибка подписи Telegram. Откройте приложение внутри Telegram.' });
  }

  // Проверяем в блокчейне TON, что кошелёк действительно владеет этим NFT
  try {
    const tonRes = await fetch(`https://tonapi.io{encodeURIComponent(wallet)}/nfts?limit=1000`);
    if (!tonRes.ok) return res.status(400).json({ error: 'Не удалось проверить кошелёк в TON' });
    const tonData = await tonRes.json();
    const ownsNft = (tonData.nft_items || []).some(item => item.address === nftAddress);

    if (!ownsNft) {
      return res.status(403).json({ error: 'Этот актив не найден на вашем кошельке!' });
    }
  } catch (e) {
    return res.status(500).json({ error: 'Ошибка проверки владения NFT' });
  }

  // Публикуем проверенный лот в вашу базу Supabase
  const SB_URL = 'https://supabase.co';
  const SB_KEY = 'sb_publishable_D4Iz9iaYzbkp84HQRLvuvg_TcLLVQ_C';

  const sbRes = await fetch(SB_URL, {
    method: 'POST',
    headers: {
      'apikey': SB_KEY,
      'Authorization': `Bearer ${SB_KEY}`,
      'Content-Type': 'application/json',
      'Prefer': 'return=representation'
    },
    body: JSON.stringify({
      type,
      name,
      price,
      mode,
      owner_id: String(user.id),
      seller_name: user.username ? '@' + user.username : (user.first_name || 'Продавец')
    })
  });

  if (!sbRes.ok) {
    return res.status(500).json({ error: 'Ошибка сохранения в базу данных: ' + sbRes.status });
  }

  const data = await sbRes.json();
  return res.status(200).json({ success: true, lot: data[0] });
}
