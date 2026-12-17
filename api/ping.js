const https = require('https');

module.exports = (req, res) => {
  const t0 = Date.now();
  const r = https.request({ host: 'sefin.producaorestrita.nfse.gov.br', path: '/SefinNacional/nfse', method: 'GET', timeout: 10000 }, (resp) => {
    resp.resume();
    res.status(200).json({ ok: true, status: resp.statusCode, ms: Date.now() - t0, regiao: process.env.VERCEL_REGION });
  });
  r.on('timeout', () => r.destroy(new Error('timeout')));
  r.on('error', (e) => res.status(200).json({ ok: false, erro: String(e), code: e.code, ms: Date.now() - t0, regiao: process.env.VERCEL_REGION }));
  r.end();
};
