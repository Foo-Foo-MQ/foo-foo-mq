require('../setup');
const { getMediaType, getSerializer } = require('../../src/amqp/serializers');

describe('Serializer lookup', function () {
  const json = { name: 'json' };
  const text = { name: 'text' };
  const customJson = { name: 'custom-json' };
  const serializers = {
    'application/json': json,
    'text/plain': text,
    'application/json; profile=custom': customJson
  };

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
