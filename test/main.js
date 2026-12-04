'use strict';

// Build first, so the tests always run against the current source
require('child_process').execSync('node "' + __dirname + '/../build"');

// Preload so that sim tests have access to Dex ASAP
const { Dex } = require('../dist/sim/dex');
global.Dex = Dex;
global.toID = Dex.toID;
