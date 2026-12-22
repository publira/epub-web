import { ApiError } from "./mutations";
import { postUpload } from "./upload-api";
import type { StoredImage } from "./uploads";

/**
 * Encrypts Build images before they leave the browser. `internal/upload`
 * defines the envelope and opens it before a conversion.
 */
const envelopeVersion = 1;
const nonceBytes = 12;
// "EPWE" and the version.
const prefix = new Uint8Array([0x45, 0x50, 0x57, 0x45, envelopeVersion]);
const headerBytes = prefix.length + nonceBytes;

interface InputIdentity {
  id: string;
  project: string;
}

interface ProjectKey {
  key: string;
  version: number;
}

const unsupported = () =>
  new ApiError("upload_unavailable", "Unsupported upload encryption.");

const uuidBytes = (uuid: string) =>
  Uint8Array.from(uuid.replaceAll("-", "").match(/../gu) ?? [], (byte) =>
    Number.parseInt(byte, 16)
  );

const getAlgorithm = (
  { id, project }: InputIdentity,
  iv: Uint8Array<ArrayBuffer>
): AesGcmParams => {
  // The IDs bind an envelope to its asset, so storage cannot swap two images.
  const ids = [uuidBytes(project), uuidBytes(id)];
  const additionalData = new Uint8Array(prefix.length + 32);
  additionalData.set(prefix);
  additionalData.set(ids[0], prefix.length);
  additionalData.set(ids[1], prefix.length + 16);
  return { additionalData, iv, name: "AES-GCM", tagLength: 128 };
};

const requestKey = async (project: string) => {
  const { key, version } = await postUpload<ProjectKey>("/key", { project });
  if (version !== envelopeVersion) {
    throw unsupported();
  }
  return crypto.subtle.importKey(
    "raw",
    Uint8Array.from(atob(key), (char) => char.codePointAt(0) ?? 0),
    "AES-GCM",
    false,
    ["decrypt", "encrypt"]
  );
};

// Keys live only in the memory of this page, as handles that cannot be read.
const keys = new Map<string, Promise<CryptoKey>>();

export const getProjectKey = (project: string): Promise<CryptoKey> => {
  const known = keys.get(project);
  if (known) {
    return known;
  }
  const request = (async () => {
    try {
      return await requestKey(project);
    } catch (error) {
      keys.delete(project);
      throw error;
    }
  })();
  keys.set(project, request);
  return request;
};

export const forgetProjectKey = (project: string) => {
  keys.delete(project);
};

/** Encrypts with a fresh nonce on every call, including a retried upload. */
export const encryptInput = async (
  file: Blob,
  identity: InputIdentity,
  version: number | undefined
): Promise<Blob> => {
  if (version !== envelopeVersion) {
    throw unsupported();
  }
  const key = await getProjectKey(identity.project);
  const nonce = crypto.getRandomValues(new Uint8Array(nonceBytes));
  const ciphertext = await crypto.subtle.encrypt(
    getAlgorithm(identity, nonce),
    key,
    await file.arrayBuffer()
  );
  return new Blob([prefix, nonce, ciphertext]);
};

const decryptInput = async (
  envelope: ArrayBuffer,
  identity: InputIdentity,
  type: string
): Promise<Blob> => {
  const header = new Uint8Array(envelope).subarray(0, headerBytes);
  if (
    header.length < headerBytes ||
    prefix.some((byte, index) => header[index] !== byte)
  ) {
    throw unsupported();
  }
  const image = await crypto.subtle.decrypt(
    getAlgorithm(identity, header.slice(prefix.length)),
    await getProjectKey(identity.project),
    new Uint8Array(envelope, headerBytes)
  );
  return new Blob([image], { type });
};

/** Downloads a stored image, decrypting one whose upload was encrypted. */
export const readStoredImage = async (
  image: StoredImage,
  signal: AbortSignal
): Promise<Blob> => {
  const response = await fetch(image.url, { signal });
  if (!response.ok) {
    throw new Error("Could not load the stored image");
  }
  return image.encrypted
    ? decryptInput(await response.arrayBuffer(), image, image.type)
    : response.blob();
};
