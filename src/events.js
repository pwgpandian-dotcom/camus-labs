// Tiny in-process event bus. Routes publish, the realtime websocket server listens.
// (For many server instances later, swap this for Postgres LISTEN/NOTIFY or Redis pub/sub.)
const { EventEmitter } = require('events');
const bus = new EventEmitter();
bus.setMaxListeners(1000);
// event: { type, store_id, outlet_id, data }
const publish = (event) => bus.emit('event', { ...event, at: new Date().toISOString() });
module.exports = { bus, publish };
