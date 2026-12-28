# Reference values for the Mantel-Haenszel risk difference with the Sato (1989) variance, the
# cross-check of the site case-mix standardisation (#258 slice S5), computed in R independently of the
# TypeScript code and of scripts/stats_refs_s5.py.
#
#   Rscript scripts/stats_refs_s5.R [path/to/epiR_3.0.3.tar.gz]
#
# Two implementations, which must agree:
# 1. epiR's own function behind epi.2by2(method = "cohort.count")$massoc.detail$ARisk.mh.sato:
#    zMHRD.Sato() from the CRAN source of epiR 3.0.3 (GPL >= 2), sourced from the tarball, not copied
#    here. Installing epiR itself needs sf and flextable (system libraries), so the script reads the one
#    function from the source package instead. With no argument it downloads the tarball from CRAN.
# 2. The published formula (Sato 1989, Biometrics 45:1323; as written in sprint-eval section 2.4) in
#    base R.
# Checked with R 4.3.3 (2024-02-29). Prints the values pinned in tests/stats-standardise.test.ts.

args <- commandArgs(trailingOnly = TRUE)
tarball <- if (length(args) > 0) args[1] else {
  d <- tempfile("epiR")
  dir.create(d)
  download.packages("epiR", destdir = d, repos = "https://cloud.r-project.org", type = "source")[1, 2]
}
src <- tempfile("epiR-src")
dir.create(src)
untar(tarball, files = c("epiR/DESCRIPTION", "epiR/R/zMHRD.Sato.R"), exdir = src)
epiR_version <- read.dcf(file.path(src, "epiR", "DESCRIPTION"))[1, "Version"]
source(file.path(src, "epiR", "R", "zMHRD.Sato.R"))

# Strata as rows (a, n1, c, n0): site A found a of n1, site B found c of n0.
sato_base <- function(s, conf) {
  a <- s[, 1]; n1 <- s[, 2]; cc <- s[, 3]; n0 <- s[, 4]; N <- n1 + n0
  w <- sum(n1 * n0 / N)
  rd <- sum((a * n0 - cc * n1) / N) / w
  P <- sum((n1^2 * cc - n0^2 * a + n1 * n0 * (n0 - n1) / 2) / N^2)
  Q <- sum((a * (n0 - cc) + cc * (n1 - a)) / (2 * N))
  v <- (rd * P + Q) / w^2
  z <- qnorm(1 - (1 - conf) / 2)
  c(rd, v, rd - z * sqrt(v), rd + z * sqrt(v))
}

# The same strata as epiR's 2 x 2 x K table: [exposure (A, B), outcome (found, missed), stratum].
as_table <- function(s) {
  dat <- array(0, dim = c(2, 2, nrow(s)))
  for (k in seq_len(nrow(s))) {
    dat[1, 1, k] <- s[k, 1]; dat[1, 2, k] <- s[k, 2] - s[k, 1]
    dat[2, 1, k] <- s[k, 3]; dat[2, 2, k] <- s[k, 4] - s[k, 3]
  }
  as.table(dat)
}

cases <- list(
  # sprint-eval section 2.4: small 20/40 vs 9/20, large 45/50 vs 72/80, at 95 percent.
  list(s = rbind(c(20, 40, 9, 20), c(45, 50, 72, 80)), conf = 0.95),
  # Three uneven strata, at 90 percent.
  list(s = rbind(c(12, 15, 30, 41), c(7, 20, 3, 9), c(40, 44, 18, 25)), conf = 0.90)
)
for (k in cases) {
  b <- sato_base(k$s, k$conf)
  e <- zMHRD.Sato(as_table(k$s), conf.level = k$conf, units = 1)
  stopifnot(max(abs(b[c(1, 3, 4)] - e)) < 1e-14)
  cat(sprintf("strata %s conf %.2f: estimate %.17g variance %.17g low %.17g high %.17g (epiR %.17g %.17g %.17g)\n",
              paste(apply(k$s, 1, paste, collapse = "/"), collapse = " "), k$conf, b[1], b[2], b[3], b[4], e[1], e[2], e[3]))
}
cat(R.version.string, "; epiR", epiR_version, "\n")
