require('../setup');
const rabbit = require('../../src/index.js');
const config = require('./configuration');

describe('Connection', function () {
  describe('on connection', function () {
    let connected;
    before(function (done) {
      rabbit.once('connected', (c) => {
        connected = c;
        done();
      });
      rabbit.configure({ connection: config.connection });
    });

    it('should assign uri to connection', function () {
      connected.uri.should.equal('amqp://guest:guest@127.0.0.1:5672/%2f?heartbeat=30&frameMax=131072');
    });

    after(function () {
      return rabbit.close('default');
    });
  });

  describe('on connection using uri', function () {
    let connected;
    before(function (done) {
      rabbit.once('connected', (c) => {
        connected = c;
        done();
      });
      rabbit.addConnection({ name: 'connectionWithUri', uri: 'amqp://guest:guest@127.0.0.1:5672/%2f?heartbeat=11&frameMax=8192' });
    });

    it('should assign uri to connection', function () {
      connected.uri.should.equal('amqp://guest:guest@127.0.0.1:5672/%2f?heartbeat=11&frameMax=8192');
    });

    after(function () {
      return rabbit.close('connectionWithUri');
    });
  });

  describe('on connection using uri with additional options', function () {
    let connected;
    before(function (done) {
      rabbit.once('connected', (c) => {
        connected = c;
        done();
      });
      rabbit.addConnection({
        name: 'connectionWithUriAndOptions',
        uri: 'amqp://127.0.0.1:5672/%2f',
        user: 'guest',
        pass: 'guest',
        heartbeat: 42,
        frameMax: 8192
      });
    });

    it('should use explicit options for values missing from the uri', function () {
      connected.uri.should.equal('amqp://guest:guest@127.0.0.1:5672/%2f?heartbeat=42&frameMax=8192');
    });

    after(function () {
      return rabbit.close('connectionWithUriAndOptions');
    });
  });

  describe('on connection using uri that conflicts with options', function () {
    let connected;
    before(function (done) {
      rabbit.once('connected', (c) => {
        connected = c;
        done();
      });
      rabbit.addConnection({
        name: 'connectionWithUriPrecedence',
        uri: 'amqp://guest:guest@127.0.0.1:5672/%2f?heartbeat=11',
        heartbeat: 42
      });
    });

    it('should prefer values from the uri', function () {
      connected.uri.should.equal('amqp://guest:guest@127.0.0.1:5672/%2f?heartbeat=11&frameMax=131072');
    });

    after(function () {
      return rabbit.close('connectionWithUriPrecedence');
    });
  });
});
