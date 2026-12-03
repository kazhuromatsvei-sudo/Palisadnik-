export default async function handler(req, res) {
  const URL = "https://supabase.co";
  const KEY = "sb_publishable_D4Iz9iaYzbkp84HQRLvuvg_TcLLVQ_C";
  const headers = { 'apikey': KEY, 'Content-Type': 'application/json', 'Prefer': 'return=representation' };

  if (req.method === 'POST') {
    const r = await fetch(URL, { method: 'POST', headers, body: JSON.stringify(req.body) });
    const data = await r.json();
    return res.status(r.status).json(data);
  } else {
    const r = await fetch(`${URL}?select=*&order=id.desc`, { headers });
    const data = await r.json();
    return res.status(r.status).json(data);
  }
}
