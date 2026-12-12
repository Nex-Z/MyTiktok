package app

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
)

// Keep the original key path so upgrades can decrypt saved credentials.
func (a *App) secretCipher(create bool) (cipher.AEAD, error) {
	file := filepath.Join(a.cfg.DataDir, "x-cookie.key")
	key, e := os.ReadFile(file)
	if create && os.IsNotExist(e) {
		key = make([]byte, 32)
		if _, e = rand.Read(key); e != nil {
			return nil, e
		}
		f, e := os.OpenFile(file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if e != nil {
			return nil, e
		}
		_, err := f.Write(key)
		if closeErr := f.Close(); err != nil || closeErr != nil {
			return nil, errors.Join(err, closeErr)
		}
	} else if e != nil {
		return nil, e
	}
	block, e := aes.NewCipher(key)
	if e != nil {
		return nil, e
	}
	return cipher.NewGCMWithRandomNonce(block)
}

func (a *App) sealSecret(raw []byte) ([]byte, error) {
	g, e := a.secretCipher(true)
	if e != nil {
		return nil, e
	}
	return g.Seal(nil, nil, raw, nil), nil
}

func (a *App) openSecret(secret []byte) ([]byte, error) {
	g, e := a.secretCipher(false)
	if e != nil {
		return nil, e
	}
	return g.Open(nil, nil, secret, nil)
}
