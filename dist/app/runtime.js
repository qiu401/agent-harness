"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createRuntime = void 0;
const path_1 = __importDefault(require("path"));
const env_1 = require("../core/env");
const session_1 = require("../core/session");
const plugins_1 = require("../plugins");
function createRuntime() {
    const projectRoot = path_1.default.resolve(__dirname, "..", "..");
    (0, env_1.loadEnv)(path_1.default.join(projectRoot, ".env"));
    const loader = (0, plugins_1.createLoader)();
    const session = new session_1.Session();
    return { loader: loader, session: session, projectRoot: projectRoot };
}
exports.createRuntime = createRuntime;
