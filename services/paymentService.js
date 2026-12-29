const axios = require('axios');
const paymentStatusStore = require('./paymentStatusStore');

const FIXED_SHIPPING_AMOUNT = 0;
const SHIPPING_ITEM_TITLE = 'Frete grátis';

function normalizeItemPrice(item) {
  const unitPrice = Number(item?.unitPrice || 0);
  if (unitPrice > 0) return unitPrice;
  const directPrice = Number(item?.price || 0);
  if (directPrice > 0) return directPrice;
  return Number(item?.oldPrice || 0);
}

exports.createPixPayment = async ({ items, customer, delivery }) => {
  const normalizedItems = Array.isArray(items) ? items : [];
  const productTotal = normalizedItems.reduce((sum, item) => {
    return sum + normalizeItemPrice(item) * Number(item?.qty || item?.quantity || 1);
  }, 0);
  const totalAmount = productTotal + FIXED_SHIPPING_AMOUNT;
  const totalInCents = Math.round(totalAmount * 100);
  const apiBaseUrl = (process.env.PAYMENT_API_URL || 'https://api.ironpayapp.com.br/api/public/v1').replace(/\/+$/, '');
  const pixEndpoint = process.env.PAYMENT_PIX_ENDPOINT || '/transactions';
  const normalizedPixEndpoint = pixEndpoint.startsWith('/') ? pixEndpoint : `/${pixEndpoint}`;
  const apiKey = process.env.PAYMENT_API_KEY;
  const defaultOfferHash = process.env.IRONPAY_OFFER_HASH;
  let offerHashByAmount = {};
  try {
    offerHashByAmount = JSON.parse(process.env.IRONPAY_OFFER_HASH_BY_AMOUNT || '{}');
  } catch {
    const error = new Error('IRONPAY_OFFER_HASH_BY_AMOUNT precisa conter um JSON válido.');
    error.statusCode = 500;
    throw error;
  }
  if (!offerHashByAmount || typeof offerHashByAmount !== 'object' || Array.isArray(offerHashByAmount)) {
    const error = new Error('IRONPAY_OFFER_HASH_BY_AMOUNT precisa ser um objeto JSON de valores e ofertas.');
    error.statusCode = 500;
    throw error;
  }
  const hasOfferMap = Object.keys(offerHashByAmount).length > 0;
  const offerHash = hasOfferMap
    ? offerHashByAmount[String(totalInCents)]
    : defaultOfferHash;
  const productHash = process.env.IRONPAY_PRODUCT_HASH;
  const postbackUrl = process.env.IRONPAY_POSTBACK_URL;
  const expireInDays = Number(process.env.IRONPAY_EXPIRE_IN_DAYS || 1);
  const cart = normalizedItems.map((item) => ({
    product_hash: productHash,
    title: item.title || SHIPPING_ITEM_TITLE,
    cover: item.image || null,
    price: Math.round(normalizeItemPrice(item) * 100),
    quantity: Number(item?.qty || item?.quantity || 1),
    operation_type: 1,
    tangible: true,
  }));

  if (!cart.length || totalInCents <= 0) {
    const error = new Error('Carrinho inválido para gerar o pagamento.');
    error.statusCode = 400;
    throw error;
  }

  if (!apiKey) {
    const error = new Error('PAYMENT_API_KEY não configurado no servidor.');
    error.statusCode = 500;
    throw error;
  }

  if (!offerHash) {
    const error = new Error(
      hasOfferMap
        ? `Não existe oferta IronPay configurada para o total de R$ ${(totalInCents / 100).toFixed(2)}.`
        : 'IRONPAY_OFFER_HASH não configurado no .env'
    );
    error.statusCode = 500;
    throw error;
  }

  if (!productHash) {
  const error = new Error('IRONPAY_PRODUCT_HASH não configurado no .env');
    error.statusCode = 500;
    throw error;
  }

  try {
    const response = await axios.post(
      `${apiBaseUrl}${normalizedPixEndpoint}`,
      {
        offer_hash: offerHash,
        amount: totalInCents,
        payment_method: 'pix',
        installments: 1,
        expire_in_days: expireInDays,
        transaction_origin: 'api',
        postback_url: postbackUrl,
        cart,
        customer: {
          name: customer.name,
          email: customer.email,
          phone_number: String(customer.phone_number || customer.phone || process.env.DEFAULT_PHONE_NUMBER || '').replace(/\D/g, ''),
          document: String(customer.document || customer.cpf || '').replace(/\D/g, ''),
          street_name: customer.street_name || delivery.address || '',
          number: customer.number || delivery.number || '',
          complement: customer.complement || delivery.complement || '',
          neighborhood: customer.neighborhood || delivery.neighborhood || process.env.DEFAULT_NEIGHBORHOOD || '',
          city: customer.city || delivery.city || '',
          state: customer.state || delivery.state || process.env.DEFAULT_STATE || '',
          zip_code: String(customer.zip_code || delivery.zip_code || delivery.cep || '').replace(/\D/g, ''),
        },
        tracking: {
          src: '',
          utm_source: '',
          utm_medium: '',
          utm_campaign: '',
          utm_term: '',
          utm_content: '',
        },
      },
      {
        params: {
          api_token: apiKey,
        },
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        proxy: false,
      }
    );

    const pixCode =
      response.data.pix_code ||
      response.data.pixCode ||
      response.data.pix?.pix_qr_code ||
      response.data.pix_qr_code ||
      null;
    const transactionHash =
      response.data.transaction_hash ||
      response.data.transactionHash ||
      response.data.pix?.transaction_hash ||
      response.data.pix?.transactionHash ||
      null;

    if (!pixCode) {
      const invalidResponseError = new Error(
      `IronPay respondeu sem código PIX válido: ${JSON.stringify(response.data)}`
      );
      invalidResponseError.statusCode = 502;
      throw invalidResponseError;
    }

    if (transactionHash) {
      paymentStatusStore.savePayment(transactionHash, {
        status: response.data.status || 'pending',
        amount: response.data.amount || totalInCents,
        paymentMethod: 'pix',
        isPaid: response.data.status === 'paid',
        pixCode,
      });
    }

    return {
      transaction_hash: transactionHash,
      status: response.data.status || 'pending',
      pix_code: pixCode,
      pix_base64:
        response.data.qr_code ||
        response.data.pix_base64 ||
        response.data.qrCode ||
        response.data.pix?.qr_code_base64 ||
        null,
      charged_total: totalAmount,
      product_total: productTotal,
      shipping_total: FIXED_SHIPPING_AMOUNT,
      source: 'ironpay',
      raw: response.data,
    };
  } catch (error) {
    const providerError = error.response?.data || error.message;
    console.error('Erro ao criar pagamento na IronPay:', {
      status: error.response?.status || null,
      code: error.code || null,
      response: providerError,
    });

    const paymentError = new Error(
      `Falha ao gerar PIX na IronPay: ${typeof providerError === 'string' ? providerError : JSON.stringify(providerError)}`
    );
    paymentError.statusCode = error.response?.status || 502;
    throw paymentError;
  }
};

exports.FIXED_SHIPPING_AMOUNT = FIXED_SHIPPING_AMOUNT;
exports.getPaymentStatus = (transactionHash) => paymentStatusStore.getPayment(transactionHash);
