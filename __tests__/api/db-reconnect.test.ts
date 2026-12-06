import { expect } from 'chai';
import { execFileSync } from 'child_process';
import path from 'path';
import mongoose from 'mongoose';
import { registerModels } from '../../app/api/db';
import { BlueprintModel } from '../../app/api/models/blueprint';
import { UserModel } from '../../app/api/models/user';

// Production, 2026-12-04: Mongo restarted, the driver reconnected, and the
// `connected` handler compiled every model again — `Blueprint` threw
// OverwriteModelError out of the event emitter and the API process died with
// the database. The restarted API then answered its first requests 500
// because the models were only compiled once the first connect landed.
describe('Database model registration', () => {
  it('survives a reconnect: a second `connected` event does not recompile models', () => {
    const blueprint = BlueprintModel.model;
    const user = UserModel.model;

    // What the driver does after Mongo comes back. Listeners run
    // synchronously, so a throwing one throws out of emit() here, exactly as
    // it threw out of the driver's reconnect handler in production.
    expect(() => mongoose.connection.emit('connected')).not.to.throw();

    expect(BlueprintModel.model).to.equal(blueprint);
    expect(UserModel.model).to.equal(user);
  });

  it('can register the models more than once', () => {
    // Batch scripts init models themselves and then construct a Database.
    const blueprint = BlueprintModel.model;
    expect(() => registerModels()).not.to.throw();
    expect(BlueprintModel.model).to.equal(blueprint);
  });

  it('compiles every model at construction, before any connection opens', function () {
    // A fresh process, so nothing is compiled yet, pointed at a port nothing
    // listens on: if a model is only compiled once a connection opens, it is
    // still undefined here.
    this.timeout(20000);
    const root = path.resolve(__dirname, '../..');
    const script = `
      const { Database } = require('./app/api/db');
      const { BlueprintModel } = require('./app/api/models/blueprint');
      const { PreviewImageModel } = require('./app/api/models/preview-image');
      const mongoose = require('mongoose');
      new Database();
      console.log(JSON.stringify({
        readyState: mongoose.connection.readyState,
        blueprint: BlueprintModel.model != null,
        previewImage: PreviewImageModel.model != null,
      }));
      process.exit(0);
    `;
    const out = execFileSync(process.execPath, ['-r', 'ts-node/register', '-e', script], {
      cwd: root,
      env: {
        ...process.env,
        TS_NODE_TRANSPILE_ONLY: 'true',
        NODE_ENV: 'test',
        DB_URI: 'mongodb://127.0.0.1:1/never_connects_test?serverSelectionTimeoutMS=100',
      },
    });
    const result = JSON.parse(out.toString().trim().split('\n').pop() as string);
    expect(result.readyState).to.not.equal(1);
    expect(result.blueprint).to.equal(true);
    expect(result.previewImage).to.equal(true);
  });
});
