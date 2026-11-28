require('../setup');
const { createDefaultSerializers, getMediaType, getSerializer } = require('../../src/amqp/serializers');

describe('Serializers', function () {
  const json = { name: 'json' };
  const text = { name: 'text' };
  const customJson = { name: 'custom-json' };
  const serializers = {
    'application/json': json,
    'text/plain': text,
    'application/json; profile=custom': customJson
  };

  describe('createDefaultSerializers', function () {
    const defaults = createDefaultSerializers();

    it('should provide the built-in content types', function () {
      Object.keys(defaults).sort().should.eql(['application/json', 'application/octet-stream', 'text/plain']);
    });

    it('should round-trip json', function () {
      const json = defaults['application/json'];
      json.deserialize(json.serialize({ a: [1, 'two'] })).should.eql({ a: [1, 'two'] });
    });

    it('should round-trip text', function () {
      const text = defaults['text/plain'];
      text.deserialize(text.serialize('héllo')).should.equal('héllo');
    });

    it('should pass bytes through', function () {
      const bytes = defaults['application/octet-stream'];
      bytes.deserialize(bytes.serialize(Buffer.from([1, 2, 3]))).should.eql(Buffer.from([1, 2, 3]));
    });

    it('should return a new registry on each call', function () {
      createDefaultSerializers().should.not.equal(defaults);
    });
  });

  describe('getMediaType', function () {
    it('should strip parameters, whitespace and case', function () {
      getMediaType('Application/JSON ; charset=UTF-8').should.equal('application/json');
      getMediaType('application/json;').should.equal('application/json');
      getMediaType('text/plain').should.equal('text/plain');
    });
  });

  describe('getSerializer', function () {
    it('should find an exact match', function () {
      getSerializer(serializers, 'application/json').should.equal(json);
    });

    it('should fall back to the media type when parameters are present', function () {
      getSerializer(serializers, 'application/json; charset=UTF-8').should.equal(json);
      getSerializer(serializers, 'application/json;').should.equal(json);
      getSerializer(serializers, 'text/plain;charset=utf-8').should.equal(text);
    });

    it('should match regardless of case', function () {
      getSerializer(serializers, 'Application/JSON').should.equal(json);
    });

    it('should prefer a serializer registered for the full content type', function () {
      getSerializer(serializers, 'application/json; profile=custom').should.equal(customJson);
    });

    it('should not find a serializer for an unknown media type', function () {
      should.not.exist(getSerializer(serializers, 'application/x-unknown; charset=UTF-8'));
    });

    it('should not match inherited object properties', function () {
      should.not.exist(getSerializer(serializers, 'constructor'));
      should.not.exist(getSerializer(serializers, 'toString; charset=UTF-8'));
    });

    it('should not find a serializer for an empty or missing content type', function () {
      should.not.exist(getSerializer(serializers, ''));
      should.not.exist(getSerializer(serializers, undefined));
    });
  });
});
