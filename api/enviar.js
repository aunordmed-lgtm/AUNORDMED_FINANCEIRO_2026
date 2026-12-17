// Relay em Sao Paulo (gru1): recebe a DPS ja assinada e envia ao Sefin Nacional com o certificado A1 (mTLS).
// A chave/certificado em PEM vem da funcao do Supabase a cada envio. Variavel na Vercel: EMISSAO_PIN
const https = require('https');

const HOSTS = { homologacao: 'sefin.producaorestrita.nfse.gov.br', producao: 'sefin.nfse.gov.br' };

module.exports = (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
  const b = req.body || {};
  if (!process.env.EMISSAO_PIN || b.pin !== process.env.EMISSAO_PIN) return res.status(401).json({ erro: 'PIN invalido' });
  const host = HOSTS[b.ambiente];
  if (!host || !b.dpsXmlGZipB64 || !b.keyPem || !b.certPem) return res.status(400).json({ erro: 'dados invalidos' });
  const payload = JSON.stringify({ dpsXmlGZipB64: b.dpsXmlGZipB64 });
  let done = false;
  const fim = (o) => { if (!done) { done = true; res.status(200).json(o); } };
  try {
    const r = https.request({
      host, path: '/SefinNacional/nfse', method: 'POST',
      key: b.keyPem, cert: b.certPem,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      timeout: 25000,
    }, (resp) => {
      const chunks = [];
      resp.on('data', (d) => chunks.push(d));
      resp.on('end', () => {
        const txt = Buffer.concat(chunks).toString('utf8');
        let body; try { body = JSON.parse(txt); } catch (e) { body = { raw: txt.slice(0, 1500) }; }
        fim({ status: resp.statusCode, body, regiao: process.env.VERCEL_REGION });
      });
    });
    r.on('timeout', () => r.destroy(new Error('timeout')));
    r.on('error', (e) => fim({ status: 0, erro: String(e), code: e.code, regiao: process.env.VERCEL_REGION }));
    r.write(payload); r.end();
  } catch (e) {
    fim({ status: 0, erro: String(e) });
  }
};
