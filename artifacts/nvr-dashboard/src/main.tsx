import { createRoot } from "react-dom/client";
import { setBaseUrl } from "@workspace/api-client-react";
import App from "./App";
import { ErrorBoundary } from "./components/error-boundary";
import { resolveAppBaseUrl } from "./lib/app-url";
import "./index.css";

// --- Supporto ingress di Home Assistant ------------------------------------
// Quando la dashboard gira come add-on di Home Assistant viene servita dietro
// un percorso di ingress del tipo `/api/hassio_ingress/<token>/`.
// Il client API generato effettua le richieste verso percorsi ASSOLUTI
// (es. `/api/nvr/cameras`): senza correzione queste richieste ignorano il
// prefisso di ingress e finiscono direttamente su Home Assistant, quindi le
// telecamere (e ogni altra chiamata API) non vengono mai caricate.
// Ricaviamo il percorso base di ingress dalla URL corrente e lo anteponiamo a
// tutte le richieste API. In modalità standalone (servita da `/`) il valore
// risulta vuoto e i percorsi assoluti continuano a funzionare come prima.
// --- Compatibilità con la traduzione automatica del browser -----------------
// Google Traduttore (Chrome) sostituisce i nodi di testo con elementi <font>.
// Quando poi React aggiorna o rimuove quei testi non li trova più al loro posto
// e la dashboard va in crash ("Failed to execute 'removeChild' on 'Node'").
// Se il nodo non è più figlio di questo elemento, l'operazione viene ignorata
// invece di interrompere l'intera interfaccia.
if (typeof Node === "function" && Node.prototype) {
  const originalRemoveChild = Node.prototype.removeChild;
  Node.prototype.removeChild = function <T extends Node>(this: Node, child: T): T {
    if (child.parentNode !== this) return child;
    return originalRemoveChild.call(this, child) as T;
  };
  const originalInsertBefore = Node.prototype.insertBefore;
  Node.prototype.insertBefore = function <T extends Node>(this: Node, newNode: T, referenceNode: Node | null): T {
    if (referenceNode && referenceNode.parentNode !== this) {
      return originalInsertBefore.call(this, newNode, null) as T;
    }
    return originalInsertBefore.call(this, newNode, referenceNode) as T;
  };
}

const apiBaseUrl = resolveAppBaseUrl();
if (apiBaseUrl) {
  setBaseUrl(apiBaseUrl);
}

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
