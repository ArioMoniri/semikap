# Reference values for the slide-QC flag evaluation (#288 E7), computed in R, independently of the
# TypeScript code.
#
#   Rscript scripts/stats_refs_e7.R
#
# Writes tests/fixtures/slide-qc/wilson.json. Base R only (no package), checked with R 4.3.3.
#
# - Each Wilson score interval: stats::prop.test(x, n, correct = FALSE)$conf.int, at 95% and at 90%,
#   with the bounds at x = 0 and x = n set to exactly 0 and 1 (the closed form's value; prop.test
#   gives them up to rounding).
# - The counts are the hand-worked tables of tests/fixtures/pathology-qc/README.md (the blur test on
#   the example slide: tiles and slides, any flag and per class, and the main endpoint with and
#   without the flagged slides) and of the small hand-worked case in tests/slide-qc.test.ts.

out_dir <- "tests/fixtures/slide-qc"
dir.create(out_dir, showWarnings = FALSE, recursive = TRUE)

counts <- list(
  # Blur test, tiles.
  c(7, 8), c(95, 97), c(7, 9), c(96, 97), c(104, 105), c(0, 1),
  # Blur test, slides.
  c(4, 4), c(1, 3), c(4, 6), c(2, 3), c(4, 5), c(6, 7),
  # Main endpoint, every slide and without the flagged ones.
  c(2, 4), c(1, 1),
  # The small hand-worked case.
  c(1, 2), c(1, 1), c(0, 1), c(3, 3)
)

wil <- function(x, n, conf) {
  ci <- as.numeric(suppressWarnings(prop.test(x, n, correct = FALSE, conf.level = conf))$conf.int)
  c(if (x == 0) 0 else ci[1], if (x == n) 1 else ci[2])
}

num <- function(v) sprintf("%.17g", v)
rows <- vapply(counts, function(k) {
  w95 <- wil(k[1], k[2], 0.95)
  w90 <- wil(k[1], k[2], 0.90)
  sprintf('    {"x": %d, "n": %d, "wilson95": [%s, %s], "wilson90": [%s, %s]}', k[1], k[2], num(w95[1]), num(w95[2]), num(w90[1]), num(w90[2]))
}, character(1))

json <- paste0(
  "{\n",
  '  "source": "R ', R.version$major, ".", R.version$minor, ', stats::prop.test(correct = FALSE)",\n',
  '  "refs": [\n', paste(rows, collapse = ",\n"), "\n  ]\n}\n"
)
writeLines(json, file.path(out_dir, "wilson.json"), sep = "")
cat("wrote", file.path(out_dir, "wilson.json"), "\n")
