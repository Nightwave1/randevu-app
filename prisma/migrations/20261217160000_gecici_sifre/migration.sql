-- Süper Admin'in ya da dükkân sahibinin verdiği geçici şifre: kullanıcı ilk girişte kendi şifresini belirler
ALTER TABLE "User" ADD COLUMN "passwordTemporary" BOOLEAN NOT NULL DEFAULT false;
