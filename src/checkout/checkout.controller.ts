import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';

@Controller()
export class CheckoutController {
  @Get('checkout')
  render(@Res() response: Response) {
    const defaultVatCode = Number(process.env.DEFAULT_VAT_CODE ?? 0);
    response.type('html').send(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Оплата</title>
<style>body{font:16px system-ui;max-width:520px;margin:48px auto;padding:0 20px;color:#18212b}label{display:block;margin:14px 0 6px}input,button{box-sizing:border-box;width:100%;padding:12px;border:1px solid #ccd3dc;border-radius:8px;font:inherit}button{margin-top:16px;background:#075be8;color:white;border:0;cursor:pointer}#payment-form{margin-top:18px}#message{color:#b00020}</style>
<h1>Оплата</h1><label>Сумма, ₽</label><input id="amount" type="number" min="1" step="0.01" value="100"><label>Email для чека</label><input id="email" type="email" required><label>Позиция</label><input id="description" value="Оплата заказа"><button id="pay">Перейти к оплате</button><div id="payment-form"></div><p id="message" role="status"></p>
<script>window.DEFAULT_VAT_CODE=${defaultVatCode};</script><script src="https://yookassa.ru/checkout-widget/v1/checkout-widget.js"></script><script>
const pay=document.querySelector('#pay'), msg=document.querySelector('#message'); let widget;
pay.onclick=async()=>{msg.textContent=''; try { const amount=Number(document.querySelector('#amount').value), email=document.querySelector('#email').value;
 const items=[{description:document.querySelector('#description').value,quantity:1,amount,vatCode:Number(window.DEFAULT_VAT_CODE||1),paymentMode:'full_payment',paymentSubject:'commodity'}];
 const r=await fetch('/payments',{method:'POST',headers:{'content-type':'application/json','Idempotency-Key':crypto.randomUUID()},body:JSON.stringify({amount,email,customerId:email,description:items[0].description,items})}); const data=await r.json(); if(!r.ok) throw Error(data.message||'Не удалось создать платеж');
 if(widget) widget.destroy(); widget=new window.YooMoneyCheckoutWidget({confirmation_token:data.confirmationToken,return_url:location.origin+'/payment/complete'}); await widget.render('payment-form');
}catch(e){msg.textContent=e.message;}};
</script></html>`);
  }

  @Get('payment/complete')
  complete(@Res() response: Response) { response.type('html').send('<!doctype html><html lang="ru"><meta charset="utf-8"><title>Оплата завершена</title><p>Спасибо. Статус платежа обновится после подтверждения ЮKassa.</p>'); }
}
