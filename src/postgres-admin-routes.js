"use strict";

// Composes the PostgreSQL owner API from focused route modules. It is not
// mounted by server.js until the PostgreSQL checkout/webhook module is ready.
const express = require("express");
const { createPostgresAdminContentRoutes } = require("./postgres-admin-content-routes");
const { createPostgresAdminOpsRoutes } = require("./postgres-admin-ops-routes");
const { createPostgresAdminCodeRoutes } = require("./postgres-admin-code-routes");
const { createPostgresPrintfulRoutes } = require("./postgres-printful-routes");

function createPostgresAdminRoutes({ pool, auth, uploadDir, publicDir, dataDir }) {
  const router = express.Router();
  router.use(createPostgresAdminContentRoutes({ pool, auth }));
  router.use(createPostgresAdminOpsRoutes({ pool, auth, uploadDir }));
  router.use(createPostgresAdminCodeRoutes({ auth, publicDir, dataDir }));
  router.use(createPostgresPrintfulRoutes({ pool, auth, uploadDir }));
  return router;
}

module.exports = { createPostgresAdminRoutes };
