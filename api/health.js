'use strict';

const { handleHealth } = require('./_backend');

module.exports = (request, response) => handleHealth(request, response);
