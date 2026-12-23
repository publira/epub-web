package upload

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"uuid"

	"github.com/publira/epub-web/internal/config"
)

// The browser encrypts each Build image with AES-256-GCM before its PUT. An
// object holds one envelope, which lib/input-encryption.ts writes and reads too:
//
//	magic "EPWE" | version (1 byte) | nonce (12 bytes) | ciphertext | tag (16 bytes)
//
// The associated data is the magic, the version, and the 16 bytes each of the
// project and asset IDs, so an envelope opens only as the asset it was made for.
const (
	inputEncryptionVersion = 1
	envelopePrefix         = "EPWE\x01"
	envelopeHeader         = len(envelopePrefix) + 12
	envelopeOverhead       = envelopeHeader + 16
	projectKeySize         = 32
)

// encryptedBuild prefixes the ledger mode of a Build project with encrypted
// inputs, and the ID of its master key follows. The format lives in the mode
// because a replica that predates encryption drops ledger fields it does not
// know, but keeps the mode and refuses to sign or convert under one it does
// not recognize.
const encryptedBuild = "build+v1."

var (
	ErrKey     = errors.New("upload encryption key is unavailable")
	ErrDecrypt = errors.New("encrypted upload could not be authenticated")
)

// InputKey lets the browser that owns a project encrypt and preview its inputs.
type InputKey struct {
	Version int    `json:"version"`
	Key     []byte `json:"key"`
}

// purpose is the mode a client asked for, whatever the format of the inputs.
func (m Mode) purpose() Mode {
	if m.encrypted() {
		return Build
	}
	return m
}

func (m Mode) encrypted() bool {
	return strings.HasPrefix(string(m), encryptedBuild)
}

// recognized reports whether this version can handle a recorded project. One
// that only had assets discarded has no mode yet.
func (m Mode) recognized() bool {
	purpose := m.purpose()
	return purpose == "" || purpose == Build || purpose == Extract
}

// overhead is how much larger a stored input is than the file it protects.
func (m Mode) overhead() int64 {
	if m.encrypted() {
		return int64(envelopeOverhead)
	}
	return 0
}

// recordedMode chooses the input format of a new project, which it keeps for
// its lifetime.
func recordedMode(mode Mode) (Mode, error) {
	if mode != Build {
		return mode, nil
	}
	keys, err := encryptionKeys()
	if err != nil || len(keys) == 0 {
		return mode, err
	}
	id, err := masterKeyID(keys[0])
	return encryptedBuild + Mode(id), err
}

func encryptionKeys() ([][]byte, error) {
	keys, err := config.StorageEncryptionKeys()
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrKey, err)
	}
	return keys, nil
}

// masterKeyID names a master key without revealing anything usable about it.
func masterKeyID(master []byte) (string, error) {
	id, err := hkdf.Key(sha256.New, master, nil, "epub-web storage master key id", 8)
	return hex.EncodeToString(id), err
}

// encryptionKey derives the key of an encrypted project, or returns nil for a
// project recorded without encryption.
func (s Service) encryptionKey(mode Mode, projectID uuid.UUID) ([]byte, error) {
	want, encrypted := strings.CutPrefix(string(mode), encryptedBuild)
	if !encrypted {
		return nil, nil
	}
	keys, err := encryptionKeys()
	if err != nil {
		return nil, err
	}
	for _, master := range keys {
		id, err := masterKeyID(master)
		if err != nil {
			return nil, err
		}
		if id == want {
			// Both IDs have a fixed length, so no two pairs share an info value.
			info := "epub-web build input v1\x00" + string(s.session.ID[:]) + string(projectID[:])
			return hkdf.Key(sha256.New, master, nil, info, projectKeySize)
		}
	}
	return nil, ErrKey
}

// InputKey returns the key of a live encrypted project to the session owning it.
func (s Service) InputKey(ctx context.Context, projectID uuid.UUID) (InputKey, error) {
	if projectID == uuid.Nil() {
		return InputKey{}, ErrInvalid
	}
	if err := s.access(ctx, false); err != nil {
		return InputKey{}, err
	}
	state, err := s.snapshot(ctx)
	if err != nil {
		return InputKey{}, err
	}
	p, err := s.project(&state, projectID, Build, false)
	if err != nil {
		return InputKey{}, err
	}
	key, err := s.encryptionKey(p.Mode, projectID)
	if err != nil {
		return InputKey{}, err
	}
	if key == nil {
		return InputKey{}, ErrMissing
	}
	return InputKey{Version: inputEncryptionVersion, Key: key}, nil
}

// envelope opens one encrypted input.
type envelope struct {
	key            []byte
	project, asset uuid.UUID
}

// open authenticates a whole object and decrypts it in place.
func (e envelope) open(data []byte) ([]byte, error) {
	if len(data) < envelopeOverhead || string(data[:len(envelopePrefix)]) != envelopePrefix {
		return nil, ErrDecrypt
	}
	aead, err := e.aead()
	if err != nil {
		return nil, err
	}
	sealed := data[envelopeHeader:]
	plain, err := aead.Open(sealed[:0], data[len(envelopePrefix):envelopeHeader], sealed, e.associatedData())
	if err != nil {
		return nil, ErrDecrypt
	}
	return plain, nil
}

func (e envelope) aead() (cipher.AEAD, error) {
	block, err := aes.NewCipher(e.key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func (e envelope) associatedData() []byte {
	return []byte(envelopePrefix + string(e.project[:]) + string(e.asset[:]))
}
