package upload

import (
	"crypto/sha1"
	"uuid"
)

var (
	uuidNamespaceURL = uuid.MustParse("6ba7b811-9dad-11d1-80b4-00c04fd430c8")
	uuidNamespaceOID = uuid.MustParse("6ba7b812-9dad-11d1-80b4-00c04fd430c8")
)

// uuidV5 derives a name-based UUID as specified by RFC 9562.
func uuidV5(namespace uuid.UUID, name []byte) uuid.UUID {
	hash := sha1.New()
	_, _ = hash.Write(namespace[:])
	_, _ = hash.Write(name)
	id := uuid.UUID(hash.Sum(nil))
	id[6] = (id[6] & 0x0f) | 0x50 // Version 5.
	id[8] = (id[8] & 0x3f) | 0x80 // RFC 9562 variant.
	return id
}
