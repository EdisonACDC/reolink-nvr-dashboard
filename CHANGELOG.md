## 2.0.0-beta.16

- **Barra oraria delle 24 ore** sopra l'elenco: una riga per telecamera con i tratti registrati, l'ora attuale e il punto in riproduzione. Un clic o un tocco avvia la riproduzione da quell'istante; passando sopra si vede l'orario.
- **Vai all'orario**: si scrive l'ora (anche con i secondi) e si preme Riproduci. Se in quel momento non si registrava, parte il primo filmato successivo.
- Si parte subito da qualsiasi punto del file: il server converte a partire da quell'istante invece che dall'inizio. La barra del lettore copre tutti i 5 minuti del file, indietro compreso.
- **Riproduzione continua**: alla fine di un file si passa da soli al successivo; nuovi pulsanti filmato precedente / successivo.
- Indicatore di caricamento durante i salti; la pausa viene mantenuta dopo un salto.

## 2.0.0-beta.15

- **Lente zoom letta direttamente dalla telecamera.** L'NVS8 non fornisce in RTSP la seconda lente delle TrackMix: per il canale 1 restituiva la vista grandangolare di un'altra telecamera, per il canale 2 un errore 404. Nuovi campi nella telecamera: "IP diretto della telecamera (lente zoom)", con utente e password facoltativi (vuoti = quelli dell'NVR). Con l'IP impostato, registrazione e diretta della lente zoom usano `Preview_01_autotrack` della telecamera.
- La password della telecamera non viene mai restituita al browser ed è nascosta negli errori. Lasciando il campo vuoto resta quella salvata.

## 2.0.0-beta.14

- **Doppia lente (TrackMix)**: nuova opzione per telecamera "Registra anche la lente zoom". Registra anche il flusso zoom/autotrack in una cartella a parte; occupa circa il doppio dello spazio.
- File di entrambe le lenti tagliati agli stessi orari (ogni 5 minuti esatti), così i filmati si abbinano con precisione.
- **Riproduzione affiancata e sincronizzata**: panoramica e zoom nello stesso istante, con una sola barra (play/pausa, ±10 s, ricerca, velocità 0,5×–8×, audio, schermo intero) e pulsante per passare a una sola lente. Nell'elenco il segno "2 lenti" indica i filmati abbinati. Sul telefono le lenti sono una sopra l'altra.
- **Zoom digitale** su ogni lente, indipendente: rotella e trascinamento sul PC, pizzico a due dita e trascinamento sul telefono, doppio clic/tocco per 2,5× o per tornare a 1×, pulsanti + / − / 1×.
- Dopo una pausa e una ricerca il video non riparte più da solo.

## 2.0.0-beta.13

- La dashboard non va più in crash ("Failed to execute 'removeChild' on 'Node'") quando Chrome la traduce automaticamente in italiano: React ignora i testi già sostituiti dal traduttore invece di bloccare l'interfaccia. Si vedeva aprendo e chiudendo un filmato con la traduzione attiva.

## 2.0.0-beta.12

- Riproduzione dei filmati al primo clic: su Chrome e Android il lettore usa sempre hls.js, che ritenta i segmenti non ancora pronti. Prima Chrome dichiarava supporto HLS nativo e il video finiva subito in "Video non disponibile"; serviva premere Riprova. Safari e l'app Home Assistant su iPhone continuano a usare il lettore nativo, con un nuovo tentativo automatico.
- Un autoplay bloccato dal browser non viene più mostrato come errore del video.
- Non compare più "Due filmati sono già in preparazione": chiudendo un filmato la sua conversione si ferma subito, le conversioni che nessuno guarda si liberano dopo pochi secondi e, se due filmati sono davvero in visione, il nuovo attende invece di fallire.
- Il calendario delle registrazioni segue il giorno locale: i filmati tra mezzanotte e l'una non finiscono più nel giorno precedente (i nomi dei file restano in UTC).
- Elenco dei filmati più veloce al primo caricamento della giornata (verifica FFprobe in parallelo) e durata mostrata in minuti e secondi interi.

## 2.0.0-beta.11

- Durata delle frecce regolabile a 0,5 / 1 / 2 secondi, con velocità predefinita 16 e STOP automatico. Il precedente impulso era di 350 ms; la causa del mancato movimento sul dispositivo reale resta da verificare.
- Lettura della posizione prima e dopo il comando, quando supportata: messaggi distinti per posizione cambiata, invariata o non verificabile. STOP e chiusura sessione restano garantiti anche in caso di errore.
- Zoom +/− non cambia più automaticamente la vista. Il selettore identifica esplicitamente la seconda lente.

## 2.0.0-beta.10

- Pannello “Controlla telecamera” sotto ogni diretta: movimento in otto direzioni, STOP, velocità e zoom +/− per i canali NVR Reolink compatibili.
- Rilevamento delle capacità del canale e dei limiti dello zoom. Le TrackMix possono passare dalla panoramica alla lente zoom (flusso autotrack).
- Ogni tocco invia un breve movimento e STOP dal server, anche se il telefono chiude la pagina. Comandi concorrenti rifiutati; STOP ha priorità. Sessioni chiuse dopo i comandi e messaggi espliciti se il NVR non conferma l’arresto.
- Zoom assoluto limitato al campo dichiarato dalla telecamera. Comandi non supportati nascosti; credenziali conservate sul server.
- Pulsanti adatti al telefono e controlli video a schermo intero. Registrazione e flusso principale invariati.

## 2.0.0-beta.9

- Legge canali presenti, porta RTSP e percorsi video dichiarati dall’NVR, senza conservare le credenziali restituite dal dispositivo. I comandi non supportati mantengono i percorsi alternativi.
- Registrazione con tentativi sui percorsi alternativi e trasporti TCP/UDP; riconnessione se il flusso si interrompe o non avanza.
- Diretta H.264/HLS dal sub-stream, con risoluzione e numero di thread limitati per la compatibilità mobile.
- Indicatore REC basato sull’avanzamento video e su file realmente scritti. Canali NVR vuoti esclusi dalla registrazione e dalla diretta.
- Elenco filmati con verifica FFprobe e durata reale; file ancora aperti o non validi esclusi. I file aperti non vengono cancellati dalla pulizia automatica.
- Riproduzione H.264/HLS temporanea dei filmati H.265; download dell’originale invariato. Al massimo due sessioni di riproduzione e pulizia automatica della cache.
- Arresto del server attende la chiusura dei registratori; comandi dei filmati visibili anche sui telefoni.

# 2.0.0-beta.8

- Avvio live condiviso tra richieste: nessuna interruzione prematura dopo 8 secondi.
- Fino a 25 secondi per tentativo, timeout RTSP di 15 secondi e fallback da TCP a UDP.
- Avanzamento visibile senza lasciare richieste HTTP lunghe aperte attraverso Home Assistant.
- Directory separate per ogni tentativo; le richieste dei segmenti non riavviano il flusso.
- Dettagli tecnici richiudibili per mantenere visibile il pulsante Riprova sul telefono.

# 2.0.0-beta.7

- Corretto il timeout RTSP di FFmpeg per video live, registrazioni e istantanee: eliminato l’errore «Option rw_timeout not found».
- Contenuto dei messaggi video mantenuto entro la larghezza della card su iPhone.

# 2.0.0-beta.6

- Lettore sempre montato: Riprova riavvia il video dopo un errore.
- HLS nativo preferito su iPhone; errori del backend visibili nella card.
- Altezza video stabile e barra comandi adattata agli schermi piccoli.
- Le etichette per canale indicano funzioni abilitate, non confermano una registrazione in corso.

# 2.0.0-beta.5

- Ogni login di verifica chiude la propria sessione con Logout.
- Salvataggio, sincronizzazione e controlli periodici condividono le verifiche ravvicinate e non eseguono login simultanei.
- In caso di errore, attesa di almeno un minuto prima di riprovare con la stessa configurazione.
- Il messaggio «max session» distingue il limite di sessioni da password errata e problemi di rete.
- La plancia non indica più automaticamente «NVR non raggiungibile» per qualsiasi errore di accesso.

Le sessioni accumulate dalla versione precedente possono rimanere attive fino alla scadenza. Il telefono può collegarsi da remoto: è Home Assistant che comunica con il NVR.

