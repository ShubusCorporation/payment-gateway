import {NotificationsService} from './notifications.service';

describe('NotificationsService', () => {
  const saved = {
    token: process.env.TELEGRAM_BOT_TOKEN,
    chatId: process.env.TELEGRAM_CHAT_ID,
    smtpUser: process.env.SMTP_USER,
    smtpPass: process.env.SMTP_PASS,
  };
  let fetchMock: jest.SpyInstance;

  afterEach(() => {
    fetchMock?.mockRestore();
    for (const [key, value] of Object.entries({
      TELEGRAM_BOT_TOKEN: saved.token,
      TELEGRAM_CHAT_ID: saved.chatId,
      SMTP_USER: saved.smtpUser,
      SMTP_PASS: saved.smtpPass,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('sends Telegram notifications to the Bot API URL with event details', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'bot-token';
    process.env.TELEGRAM_CHAT_ID = 'chat-42';
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue({ok: true} as Response);
    const service = new NotificationsService();

    await service.send('subscription.charge.failed', {subscriptionId: 'sub-1'});

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.telegram.org/botbot-token/sendMessage',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          chat_id: 'chat-42',
          text: 'subscription.charge.failed: {"subscriptionId":"sub-1"}',
        }),
      })
    );
  });

  it('does nothing when no notification channels are configured', async () => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_CHAT_ID;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    fetchMock = jest.spyOn(global, 'fetch');

    await expect(
      new NotificationsService().send('event', {})
    ).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
