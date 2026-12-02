'use strict';
// Installed before the SDK/TypeORM imports in each isolated worker. No credentials are loaded.
function forbidden(){throw Error('External network forbidden in offline evaluation');}
globalThis.fetch=async()=>forbidden();
require('node:http').request=forbidden;require('node:http').get=forbidden;
require('node:https').request=forbidden;require('node:https').get=forbidden;
require('node:net').Socket.prototype.connect=forbidden;
require('node:dgram').createSocket=forbidden;
const {api}=require('./core.cjs');
require(api+'/node_modules/typeorm').DataSource.prototype.initialize=async()=>{throw Error('Database forbidden in offline evaluation');};
