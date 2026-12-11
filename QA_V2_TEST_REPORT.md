# JokesLaunch v2 — Laporan Test Lengkap

- **Situs:** https://jokeslaunch.vercel.app/
- **Tanggal test:** 11 Desember 2026, 21:55–22:03 WIB (UI) + on-chain di sesi yang sama
- **Chain:** GenLayer Studionet (61999, GEN)
- **Kontrak v2:** `0x13625C466e5a7A33d5152Ceb51ffDB63fB985AB3`
- **Wallet test:** garapan `0xEd1095302c055d43741f1e791cd4d3f7f9Ca772C`, signing lokal (seed/key tidak pernah masuk situs/panel paste-key/browser)
- **Aturan approval:** Funny ≥ 7, Originality ≥ 5, Appropriate pass

Board akhir test: 2 joke — #0 Finalized Arguments ($GASLIT, Funny 7/10, Original 6/10, LAUNCHED, supply 0, reserve 0) dan #1 Consensus Comedy ($QUORUM, Funny 6/10, Original 7/10, REJECTED).

---

## 1. Test On-Chain

### Buy/sell $GASLIT — bug stranded v1 resmi mati ✅

| Langkah | Tx | Hasil aktual | Ekspektasi diskrit/UI | Finalize | Fee net |
|---|---|---|---|---|---|
| Buy 0,1 GEN | `0x544cd7d54723b7645cdd4f229398297b47e539dfb500523a422769a7905dd628` | **95.445 $GASLIT**, supply 95.445, reserve 0,09999982629 GEN, harga 0,000001095445 GEN (+9,5445%) | 95.445 token, dust 0,00000017371 GEN | 39,4 dtk | 0,000126304 GEN |
| Sell 47.722 | `0xf268bc9617d3e7f1705aed502fa33121a4510eb8443027d9afc14195a6710902` | Refund **0,051138107787 GEN**, supply 47.723, reserve 0,048861718503 GEN | 0,051138107787 GEN | 38,6 dtk | 0,000126304 GEN |
| Sell sisa 47.723 | `0xa09220e3bc0792137473184ba51833b6d926e7404df13f32951e5c4903f42114` | **LOLOS** — refund **0,048861718503 GEN**, supply 0, **reserve 0**, harga balik 0,000001 GEN | 0,048861718503 GEN | 38,5 dtk | 0,000126304 GEN |

- Semua angka cocok **persis sampai wei terakhir** dengan penjumlahan diskrit harga per token. Dust buy di-refund ke buyer.
- Delta GEN akhir siklus = −0,000378912 GEN = persis 3× fee. Tidak ada GEN nyangkut di curve.
- Klaim situs "estimate = exact contract math" **terverifikasi**.
- Detail: refund sell pertama baru masuk saldo beberapa detik setelah receipt finalized — UI yang membaca saldo terlalu cepat bisa sempat menampilkan saldo basi.

### Submit + judge

Joke baru (joke_id 1): *"I asked an AI validator if my joke was funny. It said: Consensus reached — three of us laughed, two are still syncing, and one has appealed to a higher court."* — Consensus Comedy ($QUORUM).

- Tx `0x35a27bf7645a7eda354994459a767ef204c5fab343c8f8e5365d5fb9dba5e57d`, finalized 52,8 detik termasuk judging, fee net 0,000080064 GEN.
- Hasil: **Funny 6/10, Original 7/10, Appropriate Yes → REJECTED** (kurang 1 poin Funny dari threshold ≥7). Alasan judge: split validator ketawa vs node masih syncing itu clever, tapi ending "higher court" kurang nyambung dan melemahkan punchline.
- Karena ditolak dan tidak resubmit, flow `launch_token` v2 belum terverifikasi on-chain di test ini ($GASLIT sudah launched sebelum test).

### Catatan kontrak

- Schema v2 sama seperti v1 (`submit_joke`, `launch_token`, `buy`, `sell`, `get_jokes/get_joke/get_token/get_balance/get_joke_count`), kecuali urutan argumen `get_balance(user, joke_id)` tertukar dibanding v1.
- Parameter curve: initial price 0,000001 GEN, slope 10⁻¹² GEN/token.
- Joke rejected tetap punya field `price` di kontrak — UI v2 menyembunyikannya (tampil "—"), terverifikasi di QA UI.
- Saldo wallet akhir: 99,951438368 GEN. Total fee test: 0,000458976 GEN.

---

## 2. QA UI (tanpa wallet, desktop 1920px)

### Yang jalan — termasuk yang dulu rusak di v1

- **Board live:** counts update sendiri (1→2 joke selama test saat $QUORUM masuk), search jalan (symbol, teks joke, nama; case-insensitive; tidak match → "No jokes match."), filter Approved/Rejected/Launched benar, sort Newest/Oldest benar.
- **Harga persis, supply benar**, dan joke rejected tampil price/supply "—" — bug lama tidak muncul lagi.
- **Detail /joke/0:** skor, alasan judge, author, price/supply/reserve/market cap, chart bonding curve, panel trade. Math market cap dan reserve cocok (di supply 95.445: market cap 0,104554748025 GEN). Back link mengembalikan scroll. /joke/1 rejected tidak ada panel trade, benar.
- **Form submit:** counter joke /2000, nama /64, symbol /12. Validasi inline jalan: joke kependekan (min 10, error muncul setelah blur, hilang saat diperbaiki), nama kepanjangan dengan angka persis ("max 64 characters (currently 65)"), nama spasi saja error required, symbol ada spasi/simbol error langsung, symbol lowercase auto-uppercase, symbol duplikat $GASLIT dan $QUORUM ditolak, symbol 13 char error (max 12). Form valid tapi disconnect: Submit tetap disabled dengan teks "Connect your wallet first".
- **Trade:** token selector dengan filter ("1 of 1 match"), preset 0,01/0,1/1 GEN, amount Buy/Sell terpisah (tidak kebawa lagi), estimate/impact/dust persis di berbagai supply (supply 95.445: 0,01 GEN → 9.090 token; 0,1 → 87.770, +8,01%; 1 → 618.034, +56,42%; sell semua 95.445 → persis reserve). Validasi jelas: "1.2.3" dan "0" error, 0,0000001 GEN benar bilang beli 0 token, 999.999.999 GEN kena warning huge-trade (+4.082.383,33% impact), sell melebihi supply error, sell pecahan 1,5 ditolak. Tombol trade disabled saat disconnect dengan teks penjelasan.
- **Navigasi/link:** anchor Board/Submit/Trade/FAQ scroll dengan heading tidak ketutup sticky header. FAQ accordion jalan, threshold di FAQ cocok dengan hasil board. Link eksternal resolve: explorer kontrak (saldo 0 GEN cocok supply 0), GenLayer Studio, docs, GitHub.
- **Loading/refresh:** tidak ada flash "0 jokes" menyesatkan — tampil "…" counts dan "Loading jokes…". Tombol Refresh ada state "Refreshing…", timestamp "last refresh … GMT+7", auto-refresh ~30 detik.
- **404 branded:** /doesnotexist → "This page didn't pass the funny-check" dengan link home, bukan 404 mentah Vercel.
- **Wallet gating:** Connect wallet tanpa extension error jelas ("No browser wallet found. Install MetaMask…"), panel testnet key warning kuat (throwaway testnet key saja, jangan mainnet, key tetap di browser), klik connect dengan key kosong kena validasi. Tidak ada key yang dimasukkan.

### Bug yang masih ada

1. **Direct anchor load rusak.** Buka /#faq atau /#submit mendarat di atas halaman, bukan di section-nya. Karena hash sudah #faq, klik FAQ setelahnya juga tidak scroll. Harusnya mendarat di section.
2. **Joke ID invalid.** /joke/999 dan /joke/abc tampil "Transaction failed. Tap Details below…" tapi tidak ada kontrol Details, dan kata "transaction" menyesatkan untuk operasi read. Harusnya "Joke not found" + link board.
3. **Label chart kepotong.** Di supply 95.445 label "You are here: 95,445 @ 0.00…" terpotong di tepi kanan chart, harga tidak kelihatan.
4. **Token selector nyangkut.** Ketik "xyzqqq", Escape, blur — teks "xyzqqq" + "0 of 1 match" tetap di field padahal token terpilih tetap $GASLIT. Harusnya revert ke nama token terpilih.
5. **Sisa dialog wallet.** Setelah error no-wallet, dialog kosong dengan tombol "Cancel" melayang tertinggal di layar; "Add Studionet to wallet" juga disabled selama pencarian wallet.
6. **Panel tidak sinkron sesaat.** Board card sempat tampil supply 0 / harga 0,000001 sementara panel trade di detik yang sama tampil supply 47.723 / reserve 0,048861718503; detail stats 95.445 sementara panel trade-nya sudah 47.723. Panel refresh di siklus berbeda dan detail/trade tidak ada timestamp "last updated" — user bisa melihat angka bertentangan.
7. **Sanitasi amount diam-diam.** "-5" jadi "5" (tanda minus dibuang, estimate untuk 5 GEN) dan "abc" mengosongkan field, tanpa pesan apa pun. Harusnya error, atau minimal tidak membalik tanda diam-diam.
8. **Nit copy/state.** Header board "1 jokes" saat count 1; detail rejected bilang "This token has not launched yet" (kesannya pending, padahal rejected permanen; tidak disebut gagal karena Funny 6 < 7); tooltip tombol submit "Fix the errors above first" muncul bahkan di form kosong bersih yang disconnect; tombol disabled masih kelihatan teal terang.
9. **Skeleton & draft.** Bar skeleton loading detail tumpang tindih; isi form submit persist setelah navigasi pergi-balik tanpa indikasi "draft tersimpan/hapus" (mungkin memang draft-saving, tapi tidak dikomunikasikan).

### Belum bisa ditest / kurang

- Cuma satu token launched, jadi ganti-ganti token (carryover amount/stale data antar token) tidak terverifikasi.
- Card board tidak tampil reserve; search tidak mencakup alasan judge atau alamat author.
- Detail rejected tidak menjelaskan threshold mana yang gagal; panel detail/trade tidak ada timestamp update.
- Joke >2000 karakter tidak ditest (nama dan symbol overlength sudah).
- Layout mobile/sempit tidak ditest (desktop saja); tidak ada horizontal overflow di 1920px selain label chart.

### Wallet-gated, tidak ditest via UI

Connect wallet beneran, prompt Add Studionet, connect via testnet key, submit/judging dari UI, tx launch dari UI, buy/sell dari UI, saldo, riwayat/konfirmasi transaksi. (Submit/judge/buy/sell sudah ditest on-chain langsung — lihat bagian 1.)

---

## 3. Verdict

- **Partial-sell solvency v2: FIXED, terbukti on-chain.** Sell separuh lalu sell sisa habis, reserve kembali tepat 0. Bug stranded v1 mati.
- **Submit/judge: jalan.** Judging ~53 detik, skor + alasan tertulis, threshold Funny ≥7 ditegakkan (6 = rejected meski Original 7). Launch step v2 belum dites karena joke ditolak.
- **UI vs on-chain: cocok.** Estimate, price impact, dan dust refund persis seperti yang UI tampilkan.
- **Sisa PR polish:** direct anchor load, error joke-not-found, sinkronisasi antar panel + timestamp, label chart, sisa dialog wallet, sanitasi amount, dan copy rejected.

---

## 4. Retest 11 Desember 2026, 23:09–23:14 WIB

### On-chain
- Kontrak/board/curve tidak berubah dari v2 (kontrak `0x13625C466e5a7A33d5152Ceb51ffDB63fB985AB3`).
- Joke baru Grandma's Seed Phrase ($GRANDMA, joke #2, tx `0x700f03f64be45716f4d20b125f4faf555893f05856c5ec56eecfcb8884f4bd42`) ditolak: Funny 5/10, Original 5/10, Appropriate Yes. Finalize 79,3 detik, fee 0,000319764 GEN (~4x fee submit sebelumnya).
- `launch_token` v2 masih belum terverifikasi on-chain. Board akhir 3 joke, saldo 99,951118604 GEN.
- Situs menambah halaman `/rescue-v1` untuk 50.000 $GASLIT v1 yang stranded; user memutuskan tidak perlu di-rescue.

### QA UI — 9 bug sisa v2
1. Direct anchor load: **FIXED** (/#faq dan /#submit mendarat di section; nav setelahnya tetap bisa scroll).
2. Joke ID invalid: **FIXED** ("Joke not found" + link board, tidak ada lagi "Transaction failed" palsu).
3. Label chart kepotong: **tidak bisa direproduksi** di supply 0; perilaku tepi kanan di supply ~95.445 belum terverifikasi tanpa trade.
4. Token selector nyangkut: **FIXED** (Escape/blur revert ke $GASLIT, hint "0 matches — Esc to keep $GASLIT").
5. Sisa dialog wallet: **FIXED** (error no-wallet bersih, tidak ada dialog kosong/Cancel melayang).
6. Panel desync + timestamp: **FIXED** (timestamp last refresh/last updated di board/trade/detail; desync tidak ter-reproduksi, angka konsisten).
7. Sanitasi amount diam-diam: **FIXED** ("-5" dan "abc" tetap apa adanya + pesan error inline).
8. Nit copy/state: **sebagian besar FIXED** (detail rejected menjelaskan Funny 6 < 7; tombol disabled muted; "1 jokes" tidak ter-reproduksi; sisa kecil: deskripsi aksesibilitas tooltip).
9. Skeleton & draft: **FIXED** (skeleton bersih tidak tumpang tindih; "Draft restored from your last visit." + "Clear draft" jalan).

### Regresi
Tidak ada bug baru/regresi. Search/filter/sort, detail /joke/0 dan /joke/1, validasi submit (termasuk joke 3100 karakter over limit), estimate/validasi trade, nav/FAQ, 404 branded ("This page bombed."), loading/refresh/auto-refresh (~30 detik, joke #2 muncul live), copy-address, dan wallet gating semua jalan. Belum ditest: layout mobile, label chart di supply tinggi, flow wallet-connected.
