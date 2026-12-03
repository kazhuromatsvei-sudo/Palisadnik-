module.exports = async (req, res) => {
  const URL = "https://supabase.co";
  const KEY = "sb_publishable_D4Iz9iaYzbkp84HQRLvuvg_TcLLVQ_C";
  const headers = { 'apikey': KEY, 'Content-Type': 'application/json', 'Prefer': 'return=representation' };

  try {
    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      const r = await fetch(URL, { method: 'POST', headers, body });
      const text = await r.text();
      return res.status(r.status).send(text);
    } else {
      const r = await fetch(`${URL}?select=*&order=id.desc`, { headers });
      const text = await r.text();
      return res.status(r.status).send(text);
    }
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};
