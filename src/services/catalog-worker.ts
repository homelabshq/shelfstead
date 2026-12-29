import { parentPort } from "worker_threads";
import { fetchCatalog, parseCatalog } from "./catalog-parser.js";

parentPort!.postMessage(parseCatalog(await fetchCatalog()));
