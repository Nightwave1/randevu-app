/**
 * Süper Admin hesabı: oluşturur, şifresini değiştirir ya da doğrulama uygulamasını sıfırlar (telefon kaybolursa).
 * Bilgiler ortam değişkenlerinden okunur (komut satırına şifre yazılmasın, PowerShell'de de aynı şekilde çalışsın):
 *
 *   ADMIN_EMAIL=yonetici@ornek.test ADMIN_PASSWORD='en-az-10-karakter' npm run admin      oluştur / şifreyi değiştir
 *   ADMIN_EMAIL=yonetici@ornek.test ADMIN_RESET_TOTP=1 npm run admin                       doğrulama uygulamasını sıfırla
 *
 * PowerShell:  $env:ADMIN_EMAIL='…'; $env:ADMIN_PASSWORD='…'; npm run admin
 * İlk girişte /admin sayfası doğrulama uygulamasını bağlamak için bir QR kodu gösterir.
 *
 * ADMIN_CHECK=1 yalnızca denetler (kurulum betiği için): hesap varsa çıkış kodu 0, yoksa 3, dükkân hesabıysa 4.
 */
import 'dotenv/config';
import { createClients } from '../src/db';
import { hashPassword } from '../src/api/auth';

const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.ADMIN_PASSWORD;
const name = process.env.ADMIN_NAME?.trim() || 'Yönetici';
const resetTotp = process.env.ADMIN_RESET_TOTP === '1';

if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  console.error('ADMIN_EMAIL tanımlı değil ya da geçersiz.');
  process.exit(1);
}
if (password !== undefined && password.length < 10) {
  console.error('ADMIN_PASSWORD en az 10 karakter olmalı.');
  process.exit(1);
}

const { app, system } = createClients();
try {
  const existing = await system.user.findUnique({ where: { email } });
  if (process.env.ADMIN_CHECK === '1') {
    const code = !existing ? 3 : existing.role !== 'SUPER_ADMIN' ? 4 : 0;
    console.log(code === 0 ? `${email}: Süper Admin hesabı var.` : code === 3 ? `${email}: hesap yok.` : `${email}: bir dükkân hesabı.`);
    process.exitCode = code;
  } else {
    if (existing && existing.role !== 'SUPER_ADMIN') {
      console.error(`${email} bir dükkân hesabı; Süper Admin için başka bir e-posta kullanın.`);
      process.exit(1);
    }
    if (!existing) {
      if (!password) {
        console.error('Yeni hesap için ADMIN_PASSWORD gerekli.');
        process.exit(1);
      }
      const user = await system.user.create({ data: { email, name, role: 'SUPER_ADMIN', passwordHash: await hashPassword(password) } });
      await system.auditLog.create({ data: { actorId: user.id, action: 'admin.account.create', entity: 'User', entityId: user.id, data: { via: 'script' } } });
      console.log(`Süper Admin hesabı oluşturuldu: ${email}\nİlk girişte ${(process.env.PUBLIC_URL ?? 'http://localhost:5173').replace(/\/+$/, '')}/admin doğrulama uygulamasını bağlamak için QR kodu gösterir.`);
    } else {
      const data: { passwordHash?: string; totpSecret?: null; totpLastStep?: null; isActive?: boolean } = {};
      if (password) data.passwordHash = await hashPassword(password);
      if (resetTotp) Object.assign(data, { totpSecret: null, totpLastStep: null });
      if (!existing.isActive) data.isActive = true;
      if (Object.keys(data).length === 0) {
        console.log(`${email} zaten Süper Admin. Değiştirmek için ADMIN_PASSWORD ya da ADMIN_RESET_TOTP=1 verin.`);
      } else {
        await system.user.update({ where: { id: existing.id }, data });
        await system.auditLog.create({
          data: { actorId: existing.id, action: 'admin.account.update', entity: 'User', entityId: existing.id, data: { via: 'script', password: !!password, resetTotp } },
        });
        if (password) console.log(`${email}: şifre değiştirildi.`);
        if (resetTotp) console.log(`${email}: doğrulama uygulaması sıfırlandı; ilk girişte yeniden bağlanacak.`);
      }
    }
  }
} finally {
  await Promise.all([app.$disconnect(), system.$disconnect()]);
}
