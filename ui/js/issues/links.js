// Shared by ingestion and the offline reader. Query keys can be percent-encoded.
export function secret(key) {
  const name = key.replace(/[\s._-]/g, "");
  return /^(?:(?:access|private|api|refresh|auth|oauth|id|bearer|session|csrf|personalaccess)?token|.*password|.*secret|apikey|authorization|cookie|credentials?|x(?:amz|goog)(?:signature|credential|securitytoken)|awsaccesskeyid|signature|sig)$/i.test(name);
}

export function safeLink(value) {
  if (!/^https?:\/\/[^/\\\s]/i.test(value) || /[\s\\]/.test(value)) return false;
  try {
    const link = new URL(value);
    return !link.username && !link.password && ![...link.searchParams.keys(), ...new URLSearchParams(link.hash.slice(1)).keys()].some(secret);
  } catch {
    return false;
  }
}
