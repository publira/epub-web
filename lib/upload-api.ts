import { ApiError, toApiError } from "./mutations";

export const postUpload = async <T>(
  path: string,
  body: unknown
): Promise<T> => {
  let response: Response;
  try {
    response = await fetch(`/api/v1/uploads${path}`, {
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
  } catch {
    throw new ApiError("network_error", "Could not connect to the server.");
  }
  if (!response.ok) {
    throw await toApiError(
      response,
      "upload_unavailable",
      "Upload unavailable."
    );
  }
  return response.status === 204 ? (undefined as T) : response.json();
};
