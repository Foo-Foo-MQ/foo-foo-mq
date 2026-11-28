// The built-in serializers, keyed by content type. `rabbit.addSerializer` adds to
// (or replaces entries in) the registry created from these.
function createDefaultSerializers () {
  return {
    'application/json': {
      deserialize: (bytes, encoding) => {
        return JSON.parse(bytes.toString(encoding || 'utf8'));
      },
      serialize: (object) => {
        const json = (typeof object === 'string')
          ? object
          : JSON.stringify(object);
        return Buffer.from(json, 'utf8');
      }
    },
    'application/octet-stream': {
      deserialize: (bytes) => {
        return bytes;
      },
      serialize: (bytes) => {
        if (Buffer.isBuffer(bytes)) {
          return bytes;
        } else if (Array.isArray(bytes)) {
          return Buffer.from(bytes);
        } else {
          throw new Error('Cannot serialize unknown data type');
        }
      }
    },
    'text/plain': {
      deserialize: (bytes, encoding) => {
        return bytes.toString(encoding || 'utf8');
      },
      serialize: (string) => {
        return Buffer.from(string, 'utf8');
      }
    }
  };
}

// Content types are case-insensitive and may carry parameters,
// e.g. `application/json; charset=UTF-8` (RFC 9110 section 8.3.1).
function getMediaType (contentType) {
  return contentType.split(';')[0].trim().toLowerCase();
}

function lookup (serializers, key) {
  // own properties only, so content types like `constructor` don't match Object.prototype
  return Object.hasOwn(serializers, key) ? serializers[key] : undefined;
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
  createDefaultSerializers,
  getMediaType,
  getSerializer
};
