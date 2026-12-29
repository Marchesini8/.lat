const express = require('express');
const router = express.Router();
const paymentService = require('../services/paymentService');
const QRCode = require('qrcode');

router.post('/quick', async (req, res) => {
  try {
    const amount = Number(req.body?.amount);
    const document = String(req.body?.cpf || '').replace(/\D/g, '');
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'O nome do cliente é obrigatório.' });
    if (!Number.isFinite(amount) || amount <= 0 || amount >= 100000000) return res.status(400).json({ error: 'Informe um valor válido maior que zero.' });
    if (document && document.length !== 11 && document.length !== 14) return res.status(400).json({ error: 'Informe CPF/CNPJ com 11 ou 14 dígitos, ou deixe vazio.' });

    const payment = await paymentService.createPixPayment({
      items: [{ title: 'Pix avulso', unitPrice: amount, qty: 1 }],
      customer: { name, document, phone_number: process.env.DEFAULT_PHONE_NUMBER || '', email: process.env.DEFAULT_PIX_EMAIL || 'pix@checkout.local' },
      delivery: {},
    });
    const pixCode = payment.pix_code || payment.pix_qr_code;
    const pixBase64 = pixCode ? await QRCode.toDataURL(pixCode, { width: 320, margin: 2 }) : null;
    return res.json({ ...payment, pix_base64: pixBase64 || payment.pix_base64 });
  } catch (error) {
    console.error('Erro ao criar cobrança Pix avulsa:', error.message);
    return res.status(error.statusCode || 500).json({ error: error.message || 'Erro ao criar cobrança Pix' });
  }
});

router.post('/checkout', async (req, res) => {
  try {
    const { items, customer, delivery } = req.body;
    if (!items || !customer) return res.status(400).json({ error: 'Dados invalidos' });
    const payment = await paymentService.createPixPayment({ items, customer, delivery });
    return res.json(payment);
  } catch (error) {
    console.error('Erro ao criar pagamento:', error.message);
    return res.status(error.statusCode || 500).json({ error: error.message || 'Erro ao criar pagamento' });
  }
});

router.get('/status/:transactionHash', (req, res) => {
  try {
    const payment = paymentService.getPaymentStatus(req.params.transactionHash);
    if (!payment) return res.json({ transactionHash: req.params.transactionHash, status: 'pending', isPaid: false });
    return res.json(payment);
  } catch (error) {
    return res.status(error.statusCode || 500).json({ error: error.message || 'Erro ao consultar pagamento' });
  }
});

module.exports = router;
