// Content types are case-insensitive and may carry parameters,
// e.g. `application/json; charset=UTF-8` (RFC 9110 section 8.3.1).

function getMediaType (contentType) {
  return contentType.split(';')[0].trim().toLowerCase();
}

function lookup (serializers, key) {
  return Object.prototype.hasOwnProperty.call(serializers, key) ? serializers[key] : undefined;
}

// Prefers an exact match so a serializer registered for a full content type
// (including parameters) still wins, then falls back to the bare media type.
function getSerializer (serializers, contentType) {
  if (typeof contentType !== 'string' || contentType === '') {
    return undefined;
  }
  return lookup(serializers, contentType) || lookup(serializers, getMediaType(contentType));
}

module.exports = {
  getMediaType,
  getSerializer
};
