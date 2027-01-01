# Runelle 2.0 / Stage-6 Standard Library Catalog (`stdlib/stage6/`)

> **Catalog:** **97 modules** (`43,802` lines, `1,133` exported functions, `52` structs, `7` enums, `5` lexical services) across 11 domains.
> **Architecture:** Pure Stage-6c/6d native Runelle modules compiled independently via content-hashed `RMI1` interfaces (`.rmi`) and linked with the Stage-6 runtime. The optional TLS client requires OpenSSL 3 for live connections.
> **Guarantees:** Zero Stage-4 legacy dependencies, zero LLVM/Node/Rust runtime overhead, 4-target cross-OS compilation (`x64-elf`, `win64-coff`, `arm64-elf`, `arm64-macho`) with bit-identical AArch64 `.text` words, deterministic safety (`exit 2`) and arithmetic (`exit 3`) traps, and zero-leak 64-bit generational virtual heap discipline (`r6_vheap_live_handles() == 0`).

---

## Separate Compilation & Usage

Every module in `stdlib/stage6/` compiles as a standalone relocatable library unit emitting a `.o`/`.obj` object file and a content-hashed `RMI1` interface (`.rmi`):

```bash
# 1. Compile a stdlib module to .o + .rmi
rc6_3 stdlib/stage6/math.runelle --lib --emit-rmi build/math.rmi -o build/math.o

# 2. Compile a consumer importing only the .rmi interface (zero source reparsing)
rc6_3 app.runelle --import-rmi build/math.rmi -o build/app.o

# 3. Link natively against runtime-stage6-vheap.o (libc.so.6 only on Linux)
cc -no-pie build/app.o build/math.o runtime-stage6-vheap.o -Wl,-z,noexecstack -o build/app
```

For multi-module builds with automatic `RMI1` hash-based incremental caching, use `tools/stage6/build-graph.js` or the native `runelle2` CLI (`tools/stage6/runelle2-cli.runelle`). To audit and verify every module on disk automatically, run:

```bash
node --test tests/stage6-stdlib-catalog.test.js
```

---

## 1. Core Memory, Strings, Formatting & Collections

| File | Module | Key Types & Exported APIs | Highlights |
| --- | --- | --- | --- |
| `mem.runelle` | `s6_mem` | `mem_zero`, `mem_eq`, `mem_find_byte`, `mem_slice`, `mem_clone` | Scope-tethered byte-buffer utilities (`tether`/`ptr_get8`/`ptr_set8`) |
| `str.runelle` | `s6_str` | `str_len`, `str_eq`, `str_concat`, `str_starts_with`, `str_ends_with`, `str_find_byte`, `str_substr`, `str_trim_ascii`, `str_parse_i64`, `str_from_i64`, `str_contains` | Owned UTF-8/ASCII string helpers on 64-bit generational handles |
| `utf8.runelle` | `s6_utf8` | `struct Utf8Step`, `utf8_valid`, `utf8_codepoint_count`, `utf8_decode_at`, `utf8_encode_cp` | RFC 3629 UTF-8 validation, decoding & encoding |
| `fmt.runelle` | `s6_fmt` | `struct FmtBuf`, `fmt_new`, `fmt_with_cap`, `fmt_free`, `fmt_len`, `fmt_clear`, `fmt_push_byte`, `fmt_push_str`, `fmt_push_i64`, `fmt_push_u64`, `fmt_push_hex`, `fmt_push_f64`, `fmt_push_bool`, `fmt_to_string` | Ergonomic growable string builder with zero-copy tethered appends |
| `vec.runelle` | `s6_vec` | `vec64_{new,with_cap,free,len,cap,push,pop,get,set,clear}`, `vecf64_{new,with_cap,free,len,cap,push,get,set,clear,dot}` | Dynamic 64-bit integer & `f64` vectors with `v2f64` SIMD dot product |
| `hashmap.runelle` | `s6_hashmap` | `map64_{new,free,len,set,has,get,get_or,del}`, `strmap_{new,free,len,set,has,get,get_or,del}` | Open-addressing hash maps (SplitMix64 / FNV-1a64, 70% load rehash) |
| `bitset.runelle` | `s6_bitset` | `bitset_{new,free,set,clear,test,popcount,and_into,or_into,xor_into}`, `bloom_{new,free,add_bytes,might_contain_bytes}` | SWAR 64-bit popcount bitset & double-hashed Bloom filter |
| `cache.runelle` | `s6_cache` | `cache_new`, `cache_free`, `cache_put`, `cache_get`, `cache_del`, `cache_evict_expired`, `cache_stats` | O(1) LRU cache with TTL expiration & hit/miss telemetry |

---

## 2. Algorithms, Ordered Storage, Spatial Geometry & Graph Theory

| File | Module | Key Types & Exported APIs | Highlights |
| --- | --- | --- | --- |
| `sort.runelle` | `s6_sort` | `sort_i64`, `radix_sort_u64`, `is_sorted_i64`, `is_sorted_u64`, `lower_bound_i64`, `upper_bound_i64`, `reverse_i64` | Introsort (median-of-3 quicksort + heapsort guard + insertion) & stable LSD 8-bit radix sort |
| `heap.runelle` | `s6_heap` | `minheap_{new,free,len,peek,push,pop}`, `deque_{new,free,len,push_back,push_front,pop_back,pop_front,peek_front,peek_back}` | Binary min-heap priority queue & power-of-2 ring deque |
| `graph.runelle` | `s6_graph` | `graph_{new,free,add_edge,bfs_dist,topo_sort,dijkstra}`, `dsu_{new,free,find,unite,same}` | Directed weighted graphs (BFS, Kahn topo sort w/ cycle detection, Dijkstra) & union-find DSU |
| `btree.runelle` | `s6_btree` | `btree_{new,free,len,put,has,get,del,min_key,max_key,range_count,range_sum,encode_wal,decode_wal}` | Embedded ordered B+Tree KV store with checksummed crash-safe WAL snapshots |
| `geo.runelle` | `s6_geo` | `struct GeoPt`, `geo_{pt,cross,dist_2d,segments_intersect,polygon_signed_area,polygon_area,point_in_polygon,convex_hull,haversine_km}` | 2D computational geometry (Andrew's convex hull, ray-casting PIP) & geodesic Haversine distance |
| `pathfind.runelle` | `s6_pathfind` | `grid_{new,free,set_wall,get_wall}`, `astar_grid_{path,dist}`, `spatial_{index_new,index_free,nearest,radius_count}`, `nearest_neighbor_2d` | 2D grid A* shortest-path search & 2D KD-tree spatial nearest-neighbor queries |
| `trie.runelle` | `s6_trie` | `trie_{new,free,insert,has,count_prefix,longest_prefix_len}`, `fsm_{new,free,set_trans,set_trans_range,set_accept,is_accepting,step,run_bytes,accepts_bytes}` | Compact byte prefix trie & deterministic finite-state table machine |

---

## 3. Numerics, Linear Algebra, Statistics, Signal Processing & ML

| File | Module | Key Types & Exported APIs | Highlights |
| --- | --- | --- | --- |
| `math.runelle` | `s6_math` | `struct Vec2`/`Vec3`/`Vec4`, `abs_*`/`min_*`/`max_*`/`clamp_*`, `lerp_f64`, `vec2_dot`, `vec3_{dot,cross}`, `vec4_{add,dot}`, `dot_f32_simd`, `xorshift64` | Native `i64`/`f64`/`v2f64`/`v4f32` math & `sret` vector structs |
| `math3d.runelle` | `s6_math3d` | `struct Vec3`/`Vec4`/`Quat`, `vec3_*`, `quat_{identity,from_axis_angle,mul,normalize,rotate_vec3}`, `mat4_{identity,translate,scale,perspective,mul,transform_vec4}`, `ray_sphere_hit`, `ray_aabb_hit` | 3D graphics, quaternion rotations, 4x4 matrices (`v2f64` SIMD) & ray intersections |
| `bigint.runelle` | `s6_bigint` | `big_{from_u64,from_hex,to_hex,free,cmp,add,sub,mul,mod,modpow}` | Arbitrary-precision unsigned integers (little-endian `u32` limbs, modular exponentiation) |
| `decimal.runelle` | `s6_decimal` | `dec_{from_i64,parse,format,add,sub,mul,div,round_cents}` | Exact fixed-point decimal arithmetic ($10^6$ micro-units, 128-bit intermediate `mul`/`div`) |
| `linalg.runelle` | `s6_linalg` | `linalg_{transpose,matvec,matmul,lu_solve,det,inv,cholesky,qr}` | Dense matrix algebra with partial pivoting LU/Gauss-Jordan, Cholesky & Modified Gram-Schmidt QR (`v2f64` SIMD) |
| `stats.runelle` | `s6_stats` | `struct WelfordSummary`/`OlsFit`, `stats_{welford,mean,var_pop,var_sample,stddev,quantile,median,pearson,ols,kmeans_1d}` | Numerically stable Welford statistics, heapsort quantiles, OLS regression & 1D k-means |
| `fft.runelle` | `s6_fft` | `fft_{pack_real,forward,inverse,power_spectrum,magnitude_spectrum,hann_window,apply_hann_complex}` | Iterative radix-2 Cooley-Tukey FFT/IFFT with `v2f64` SIMD butterflies |
| `tensor.runelle` | `s6_tensor` | `sqrt_f64`, `exp_f64`, `dot_f32`, `dot_f64`, `gemm_f32`, `gemm_f64`, `rmsnorm_f64`, `softmax_f64`, `silu_f64`, `q8_dot` | `v4f32`/`v2f64` SIMD tensor kernels, GEMM, RMSNorm, softmax, SiLU & int8 quantized dot |
| `nn.runelle` | `s6_nn` | LayerNorm, RoPE rotary embeddings, causal `sdpa_f64`, top-k/argmax/temperature sampling, byte tokenizer | Transformer & neural-network inference primitives |
| `optim.runelle` | `s6_optim` | SGD with momentum, AdamW step, MSE & Cross-Entropy loss+grad, cosine LR schedule | `v2f64` SIMD gradient optimizers & training loops |
| `complex.runelle` | `s6_complex` | `struct Complex64`/`QuadRoots`, `c64_{make,add,sub,mul,div,conj,abs,arg,exp}` | Exact IEEE-754 complex arithmetic & quadratic roots |
| `numeric.runelle` | `s6_numeric` | `struct RootResult`/`PolyEval`/`OdeState2`, `bisect_root`, `newton_root`, `quad_{simpson,gauss_legendre}`, `rk4_{step,integrate,integrate_trace,integrate_sys2}` | Root finding, quadrature, RK4 ODE integrators & cubic splines (zero `libm`) |

---

## 4. Concurrency, Actors, Channels & Reactive Runtime

| File | Module | Key Types & Exported APIs | Highlights |
| --- | --- | --- | --- |
| `sync.runelle` | `s6_sync` | `Atomic64`, `Mutex`, `Chan64`, `enum ChanRecv`, `WaitGroup` | Checked 64-bit atomics, non-recursive mutexes, bounded MPMC channels & wait groups |
| `thread.runelle` | `s6_thread` | `thread_spawn`, `thread_join`, `thread_id`, `cpu_count`, `sleep_ms`, `yield_now`, `parallel_run_n` | Native OS threads over 64-shard MT generational vheap (zero `libpthread` `NEEDED`) |
| `ring.runelle` | `s6_ring` | `enum RingPop`/`WorkPop`, `ring_{new,free,cap,len,try_push,try_pop}`, `wq_*` | Thread-safe bounded ring buffer & closeable MPMC work queue |
| `pool.runelle` | `s6_pool` | `pool_{new,submit,wait_all,workers,pending,completed,shutdown}`, `parallel_for_chunks` | Fixed-size worker thread pool & parallel chunked iteration |
| `actor.runelle` | `s6_actor` | `actor_{spawn,send,ask,processed,stop}` | OS-threaded stateful actor runtime with async send & sync request/reply |
| `reactor.runelle` | `s6_reactor` | `reactor_{new,free,now,pending,schedule_at,schedule_after,tick}`, `cancel_*`, `limiter_*`, `cb_*` | Deterministic timer-wheel event loop, cancellation tokens, rate limiter & circuit breaker |
| `taskloop.runelle` | `s6_taskloop` | `loop_{new,add,run}`, `task_*` | [Opt-in bounded resumable callbacks](STAGE6_TASKLOOP.md), timers, socket readiness and pool helpers |
| `pubsub.runelle` | `s6_pubsub` | `enum PubSubRecv`, `pubsub_{topic_match,new,free,sub_count,published_total,subscribe,unsubscribe,publish,try_recv,sub_len}` | Thread-safe hierarchical Pub/Sub broker with `*`/`#` wildcards & bounded subscriber queues |
| `retry.runelle` | `s6_retry` | `deadline_*`, `retry_policy_{new,free}`, `retry_{next_delay_ms,run}`, counting Semaphore / Bulkhead | Exponential backoff w/ jitter, deadline budgets & lock-free concurrency bulkhead |
| `nursery.runelle` | `s6_nursery` | `nursery_{new,cancel_flag,is_cancelled,cancel,spawn,task_count,completed_count,first_error,join_all,result,free}` | Structured concurrency TaskGroup with shared error cancellation & guaranteed join-all |

---

## 5. Systems, Filesystem, CLI, Time & Identifiers

| File | Module | Key Types & Exported APIs | Highlights |
| --- | --- | --- | --- |
| `streams.runelle` | `s6_streams` | `stream_{open,seek,read,write_all,sync,close}`, `dir_snapshot`, `dir_entry`, `settings_patch` | [Binary streams and guarded settings updates](stage6-installed-io.md) |
| `capture.runelle` | `s6_capture` | `capture_{run,status,stdout,stderr}` | [Timed child output and exit status](stage6-installed-io.md) |
| `io.runelle` | `s6_io` | `io_{read_file,write_file,exists,mkdir,mtime_ns,env,println,eprintln,clock_ns,spawn_wait}` | Cross-OS file, environment, monotonic clock & subprocess I/O |
| `path.runelle` | `s6_path` | `path_{is_abs,normalize,join,dirname,basename,ext}` | Pure lexical path manipulation & normalization |
| `args.runelle` | `s6_args` | `args_{count,get,has_flag,get_opt,positional}` | CLI flag & positional argument parser over `r6_argc`/`r6_argv` |
| `time.runelle` | `s6_time` | `struct DateTime`, `is_leap_year`, `days_in_month`, `epoch_to_datetime`, `datetime_to_epoch`, `datetime_{format,parse}_iso8601` | O(1) Gregorian calendar arithmetic & RFC 3339 / ISO-8601 codec |
| `cron.runelle` | `s6_cron` | `cron_parse`, `cron_matches`, `cron_next_epoch` | 5-field POSIX cron expression parser & next-fire scheduler |
| `uuid.runelle` | `s6_uuid` | `uuid_{v7,v4,format,parse,version,cmp}` | RFC 9562 time-ordered UUIDv7 & random UUIDv4 generation/parsing |

---

## 6. Data Formats, Serialization, Durability, Search & Analytics

| File | Module | Key Types & Exported APIs | Highlights |
| --- | --- | --- | --- |
| `json.runelle` | `s6_json` | `json_{validate,has_key,get_str,get_i64,escape_str}` | Fast zero-allocation raw JSON scanner, validator & escaper |
| `jsonpath.runelle` | `s6_jsonpath` | `jsonpath_{exists,type,get_raw,get_str,get_i64,get_bool,array_len}`, `jschema_{new,free,require,optional}` | `$.a.b[0].c` JSONPath lookup & AI agent structured-output schema validator |
| `toml.runelle` | `s6_toml` | `toml_{parse,free,count,has,get_str,get_i64,get_bool,get_array_len}` | Project manifest (`runelle.toml`) parser with sections, escapes & arrays |
| `yaml.runelle` | `s6_yaml` | `yaml_{parse,free,count,has,get_str,get_i64,get_bool,list_len,list_get}` | Indented YAML-subset parser with nested dotted keys, `- list` items & inline arrays |
| `dotenv.runelle` | `s6_dotenv` | `dotenv_{parse,free,count,has,get,get_section,get_i64,get_bool}` | `.env` & `.ini` parser with quotes, escapes, `[section]` prefixes & `${VAR}` interpolation |
| `csv.runelle` | `s6_csv` | `csv_{count_rows,count_cols,get_cell}` | RFC 4180 CSV parser supporting quoted commas, newlines & `""` escapes |
| `mime.runelle` | `s6_mime` | MIME type lookup, Content-Type parameter parser & HTTP `multipart/form-data` boundary parser | Web & agent payload framing |
| `encoding.runelle` | `s6_encoding` | `base32_{encode,decode}`, `base58_{encode,decode}`, `qs_{encode_component,decode_component,new,free,count,append,set,has,get,parse,serialize}` | RFC 4648 Base32, Base58 & URL query-string form codecs |
| `base85.runelle` | `s6_base85` | `z85_{encode,decode}`, `ascii85_{encode,decode}`, `rle_{encode,decode}` | RFC 32 Z85, Adobe Ascii85 & PackBits byte RLE codecs |
| `binpack.runelle` | `s6_binpack` | `struct LebDecode`, `zigzag_{encode,decode}`, `uleb128_{encode,decode}`, `pack_writer_*`, `pack_reader_*` | Compact binary framing with ZigZag & ULEB128 varints |
| `wal.runelle` | `s6_wal` | Durable framed Write-Ahead Log with CRC32, monotonic LSN & torn-tail crash recovery | Crash-safe append-only storage log |
| `search.runelle` | `s6_search` | Inverted index & BM25 relevance scoring | Local full-text search & AI RAG ranking |
| `table.runelle` | `s6_table` | Columnar typed `i64`/`f64`/`str` DataFrame with filter/sum/avg/min/max/sort_by | In-memory analytical column store |

---

## 7. Cryptography, Hashing, ECC, Compression & Authentication

| File | Module | Key Types & Exported APIs | Highlights |
| --- | --- | --- | --- |
| `hash.runelle` | `s6_hash` | `fnv1a64`, `fnv1a64_slice`, `crc32`, `hex_encode`, `sha256_bytes`, `sha256_hex` | Core FNV-1a64, IEEE 802.3 CRC32 & FIPS 180-4 SHA-256 digests |
| `ecc.runelle` | `s6_ecc` | `struct EccWord`/`EccDecode`, `ecc_{check_byte,encode,decode}`, `xxh64`, `crc16_ccitt`, `crc16_xmodem` | Hamming(72,64) SECDED single-bit correction / double-bit detection, XXH64 & CRC16 |
| `crypto.runelle` | `s6_crypto` | `sha256`, `hmac_sha256`, `chacha20_xor`, `ct_eq`, `hex_{encode,decode}`, `base64_{encode,decode}` | RFC 2104 HMAC-SHA256, RFC 8439 ChaCha20, constant-time compare & codecs |
| `sha512.runelle` | `s6_sha512` | FIPS 180-4 SHA-512 & HMAC-SHA512 | 64-bit word cryptographic digests |
| `aead.runelle` | `s6_aead` | RFC 8439 Poly1305 & ChaCha20-Poly1305 AEAD seal/open with AAD & constant-time verify | Authenticated encryption with associated data |
| `kdf.runelle` | `s6_kdf` | RFC 5869 HKDF-SHA256 extract/expand, RFC 8018 PBKDF2-HMAC-SHA256 & RFC 6238 TOTP | Key derivation functions & time-based one-time passwords |
| `blake3.runelle` | `s6_blake3` | Official BLAKE3-256 single-chunk & multi-chunk Merkle hash | High-speed cryptographic hashing |
| `x25519.runelle` | `s6_x25519` | `x25519`, `x25519_base`, `x25519_is_zero`, `x25519_ct_eq` | Constant-time RFC 7748 Curve25519 Diffie-Hellman key exchange |
| `ed25519.runelle` | `s6_ed25519` | `ed25519_pubkey`, `ed25519_sign`, `ed25519_verify` | RFC 8032 Ed25519 digital signatures over Twisted Edwards Curve25519 |
| `compress.runelle` | `s6_compress` | `crc32`, `adler32`, `lz_compress`, `lz_decompress` | Fast hash-table LZ77/LZ4-style block codec with CRC32 corruption rejection |
| `jwt.runelle` | `s6_jwt` | HS256 JWT signing, verification, base64url & `exp`/`nbf` claim checks | RFC 7519 stateless token auth with constant-time signature verification |

---

## 8. Web, Networking, Wire Protocols, HTML & AI Agent Protocols

| File | Module | Key Types & Exported APIs | Highlights |
| --- | --- | --- | --- |
| `ip.runelle` | `s6_ip` | IPv4/IPv6 parse/format, CIDR subnet matching & private/loopback classification | Network addressing & policy predicates |
| `url.runelle` | `s6_url` | `url_{parse,free,scheme,host,port,path,query,fragment,pct_encode,pct_decode,is_safe_public}` | RFC 3986 URL parser (incl. IPv6) & fail-closed SSRF guard |
| `tls.runelle` | `s6_tls` | `tls_exchange` | [Bounded verified client](../tools/stage6/NATIVE.md#optional-tls-client) requiring the OpenSSL 3 runtime |
| `http.runelle` | `s6_http` | `http_{parse_req,req_method,req_path,req_header,req_body,req_free,build_resp,parse_status,decode_chunked,route_match}` | HTTP/1.1 request/response framing, chunked decoding & `:param` routing |
| `ws.runelle` | `s6_ws` | `ws_{encode_frame,decode_frame,frame_opcode,frame_fin,frame_masked,frame_payload,frame_consumed,frame_free}` | RFC 6455 WebSocket 7/16/64-bit wire framing & XOR masking |
| `resp.runelle` | `s6_resp` | Redis RESP2/RESP3 frame encoder & streaming parser | Binary-safe request/response wire protocol |
| `html.runelle` | `s6_html` | `html_{extract_text,count_tag,find_attr,find_by_id_text}` | Native HTML tokenizer, script/style stripping, entity decoding & attribute queries |
| `mcp.runelle` | `s6_mcp` | `service McpPolicy`, `mcp_{build_request,build_result,build_error,extract_method,extract_id,registry_*}` | JSON-RPC 2.0 / MCP tool registry with lexical `service`/`foundation` capability guards |

---

## 9. Text Engines, Scripting, Pattern Matching & Developer Tooling

| File | Module | Key Types & Exported APIs | Highlights |
| --- | --- | --- | --- |
| `regex.runelle` | `s6_regex` | `regex_{compile,free,is_match,find_start,find_end}` | Linear-time $O(nm)$ Thompson NFA engine immune to catastrophic backtracking (ReDoS) |
| `template.runelle` | `s6_template` | `tpl_ctx_{new,free,len,set,set_bool,has}`, `tpl_escape_html`, `tpl_render` | Mustache-style `{{var}}`, `{{{raw}}}` & nested `{{#if}}`/`{{#unless}}` HTML templates |
| `diff.runelle` | `s6_diff` | `struct DiffStats`, `diff_{levenshtein,similarity_bps,lcs_lines,line_stats,unified,patch_changes}` | Edit distance, LCS line diff & multi-hunk unified diff renderer |
| `markdown.runelle` | `s6_markdown` | `md_{escape_html,render_inline,to_html}` | CommonMark subset to HTML renderer with XSS link neutralization |
| `semver.runelle` | `s6_semver` | `struct SemVer`, `semver_{parse,is_valid,compare,satisfies,bump_major,bump_minor,bump_patch}` | Full SemVer 2.0.0 parser, precedence comparator & `^`/`~`/`>=` range matcher |
| `lex.runelle` | `s6_lex` | Span/line/col locator & caret diagnostic formatter (`error[E001]: ...`) | Compiler & tooling source diagnostics |
| `expr.runelle` | `s6_expr` | Pratt expression/mini-language parser, bytecode compiler & stack VM | Embeddable expression & scripting engine |
| `sexpr.runelle` | `s6_sexpr` | `struct SexprEvalRes`, `sexpr_{parse,free,kind,int,str,list_len,list_get,format,pretty,eval}` | S-expression parser, pretty-printer & lexical evaluator |
| `glob.runelle` | `s6_glob` | `*`/`?`/`**`/`[abc]` glob pattern matcher & ignore-rule evaluator | Path & file-filter matching |

---

## 10. Graphics, Audio DSP, Binary Backends & Spell-Syntax Foundations

| File | Module | Key Types & Exported APIs | Highlights |
| --- | --- | --- | --- |
| `canvas2d.runelle` | `s6_canvas2d` | `canvas_{rgba,new,free,width,height,clear,put_pixel,get_pixel,alpha_blend_pixel,fill_rect,draw_line,fill_circle,encode_ppm,encode_png}` | Software RGBA8 rasterizer with native P6 PPM & CRC32/Adler32 PNG encoders |
| `audio_dsp.runelle` | `s6_audio_dsp` | `sin_f64`, `cos_f64`, `dsp_{gen_sine,biquad_lowpass_coeffs,biquad_process,mix_stereo,rms_f64,encode_wav_pcm16}` | Oscillators, DF-II biquad filter, `v2f64` SIMD stereo mix/RMS & PCM16 WAV encoder |
| `wasm_emit.runelle` | `s6_wasm_emit` | `wasm_{buf_*,op_*,new,free,add_type,add_func,add_func_locals,emit_binary,emit_add_and_fib}` | Native WebAssembly 1.0 binary module builder (LEB128/sLEB128) |
| `gpu_emit.runelle` | `s6_gpu_emit` | `gpu_emit_wgsl_{saxpy,gemm}`, `gpu_emit_ptx_{vec_add,dot_f32}` | WGSL & CUDA PTX 8.0 compute shader code generators |
| `obj_inspect.runelle` | `s6_obj_inspect` | `struct ObjSummary`, `obj_{detect_format,arch_id,section_count,inspect_summary}`, `rmi_extract_hash` | Zero-copy ELF64, PE/COFF, Mach-O 64, Wasm & `RMI1` binary inspector |
| `grimoire.runelle` | `s6_grimoire` | Spell-syntax `ManaBudget`, `AuditCircle` foundations, `Omen` results & `ward` guards | Signature Fate-inspired Spell-dialect (`art`/`bind`/`form`/`element`/`foundation`/`channel`/`anchor`/`ward`/`grant`) standard helpers |

### GPU emitter launch requirements

`s6_gpu_emit` returns shader source strings. The caller owns compilation, device
limits, buffer sizes, launch geometry and synchronization. Padded indices and
linear element offsets must fit in `u32`.

- PTX `dot_f32` takes two arrays of `n` floats and a separate partial output array.
  Use a one-dimensional grid of one-dimensional blocks, 1–256 threads per block.
  Allocate one float per block. Each block reduces its products in a fixed binary
  tree, counting lanes past `n` as zero. Combine those partial sums to obtain the
  full dot product. Wider blocks exit without writing a result.
- WGSL `gemm` uses row-major `A[m,k]`, `B[k,n]` and `C[m,n]`. Dispatch one
  workgroup per output tile, rounding up on each axis (x covers columns).
  Partial tiles zero-fill missing inputs before the workgroup barrier.
  Choose a tile size whose square fits the device's workgroup limit.

`node --test tests/stage6-backends-emit.test.js` runs the native emitter, checks
the WGSL guards and simulates the emitted PTX reduction rounds on CPU. Shader
assembly, validation by a device toolchain and GPU execution remain separate
qualification steps.

---

## 11. Observability, Distributed Systems & Verification

| File | Module | Key Types & Exported APIs | Highlights |
| --- | --- | --- | --- |
| `log.runelle` | `s6_log` | Structured JSON/logfmt logger (`TRACE..ERROR`) with lexical `service LogSink` | Zero-allocation effect-injected structured logging |
| `metrics.runelle` | `s6_metrics` | Counter, Gauge, Histogram & Prometheus text exposition renderer | Native telemetry & observability exposition |
| `crdt.runelle` | `s6_crdt` | G-Counter, PN-Counter, LWW-Register, OR-Set with verified ACI merge laws | Conflict-free replicated data types |
| `hlc.runelle` | `s6_hlc` | Hybrid Logical Clock (`tick`, `recv`, `compare`, `pack_u64`) | Monotonic 64-bit causal timestamps |
| `merkle.runelle` | `s6_merkle` | SHA-256 binary Merkle tree & $O(\log N)$ inclusion proof generation/verification | Cryptographic authenticated state proofs |
| `proptest.runelle` | `s6_proptest` | `struct PropResult`, `rng_{new,free,next_u64,range_i64}`, `proptest_{shrink_i64,check_i64}`, `dst_*` | SplitMix64 PRNG, binary-search counterexample shrinker & deterministic simulation harness |

---

## Verification & Quality Matrix

Every module in `stdlib/stage6/` is continuously verified against the following invariants:

1. **Separate Compilation (`RMI1`):** Compiles cleanly via `rc6_3 <mod>.runelle --lib --emit-rmi <mod>.rmi -o <mod>.o` with a valid 64-bit FNV-1a interface `HASH`, unique `MODULE` name, and deterministic byte-identical object output.
2. **4-Target Cross-OS Emission:** Emits valid objects for `x64-elf`, `win64-coff`, `arm64-elf`, and `arm64-macho` with **100% bit-identical AArch64 `.text` words** between `arm64-elf` and `arm64-macho`.
3. **ELF & Memory Hygiene:** Linked executables depend solely on `libc.so.6` with non-executable `GNU_STACK RW`, zero Stage-4 runtime symbols, and `r6_vheap_live_handles() == 0` at exit.
4. **Source Hygiene:** Zero hardcoded user home paths and zero restricted competitor names across all source files and documentation.
