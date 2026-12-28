# Reference values for continuous agreement on a scored endpoint (#288 E2), computed in R,
# independently of the TypeScript code.
#
#   Rscript scripts/stats_refs_e2.R
#
# Reads tests/fixtures/continuous-agreement/{ki67,hscore,tps}.csv (made-up tables of scores) and
# writes tests/fixtures/continuous-agreement/refs.json. Checked with R 4.3.3 and the CRAN packages
# irr 0.85, BlandAltmanLeh 0.3.1 and jsonlite 2.1.0, and epiR 3.0.3's epi.ccc. epiR itself needs sf
# (GDAL), which would not install here, so its self-contained source file R/epi.ccc.R, from the CRAN
# tarball epiR_3.0.3.tar.gz, is sourced instead when the package is missing:
#
#   EPIR_CCC_R=path/to/epiR/R/epi.ccc.R Rscript scripts/stats_refs_e2.R
#
# - Bland-Altman (1986): bias and limits bias +/- z SD of product - reference, from base R
#   (mean, sd, qnorm), checked against BlandAltmanLeh::bland.altman.stats. The bias interval is the
#   Student t interval; each limit's interval is Bland & Altman (1999, Stat Methods Med Res 8:135)
#   limit +/- t SD sqrt(1/n + z^2 / (2 (n - 1))), t on n - 1 degrees of freedom, by hand in base R:
#   BlandAltmanLeh's own limit intervals use the older SD sqrt(3 / n) approximation, so they are not
#   the reference. On the log scale the differences are log(product + c) - log(reference + c), with
#   the plan's offset c.
# - Lin's CCC (1989, with the 2000 correction) and its Fisher-z interval: epiR::epi.ccc with
#   ci = "z-transform" (1/n moments, as Lin defines them).
# - ICC(A,1) (McGraw & Wong 1996; Shrout & Fleiss ICC(2,1)): two-way random effects, absolute
#   agreement, single measure, with its F-based interval: irr::icc(model = "twoway",
#   type = "agreement", unit = "single").
# - Agreement at each cut-off: Wilson score intervals from stats::prop.test(correct = FALSE).
suppressPackageStartupMessages({
  library(irr)
  library(BlandAltmanLeh)
  library(jsonlite)
})

dir <- "tests/fixtures/continuous-agreement"
conf <- 0.95
z <- qnorm(1 - (1 - conf) / 2)

wil <- function(x, n) {
  if (n == 0) return(list(x = x, n = n, estimate = NULL, low = NULL, high = NULL))
  ci <- as.numeric(suppressWarnings(prop.test(x, n, correct = FALSE, conf.level = conf))$conf.int)
  list(x = x, n = n, estimate = x / n, low = if (x == 0) 0 else ci[1], high = if (x == n) 1 else ci[2])
}

ba <- function(ref, prod, scale, offset) {
  d <- if (scale == "linear") prod - ref else log(prod + offset) - log(ref + offset)
  n <- length(d)
  bias <- mean(d)
  s <- sd(d)
  t <- qt(1 - (1 - conf) / 2, n - 1)
  se_loa <- s * sqrt(1 / n + z^2 / (2 * (n - 1)))
  lo <- bias - z * s
  hi <- bias + z * s
  if (scale == "linear") {
    leh <- bland.altman.stats(prod, ref, two = z)
    stopifnot(abs(leh$mean.diffs - bias) < 1e-12, abs(leh$lower.limit - lo) < 1e-12, abs(leh$upper.limit - hi) < 1e-12)
  }
  list(n = n, bias = bias, sd = s, z = z, loaLow = lo, loaHigh = hi,
       biasCi = c(bias - t * s / sqrt(n), bias + t * s / sqrt(n)),
       loaLowCi = c(lo - t * se_loa, lo + t * se_loa), loaHighCi = c(hi - t * se_loa, hi + t * se_loa))
}

if (requireNamespace("epiR", quietly = TRUE)) {
  epi.ccc <- epiR::epi.ccc
  epir <- as.character(packageVersion("epiR"))
} else {
  source(Sys.getenv("EPIR_CCC_R"))
  epir <- "3.0.3 (R/epi.ccc.R sourced)"
}

ccc <- function(ref, prod) {
  r <- epi.ccc(ref, prod, ci = "z-transform", conf.level = conf)$rho.c
  # Lin (1989) by hand, with 1/n moments: the same estimate.
  n <- length(ref)
  sxy <- sum((ref - mean(ref)) * (prod - mean(prod))) / n
  hand <- 2 * sxy / (sum((ref - mean(ref))^2) / n + sum((prod - mean(prod))^2) / n + (mean(ref) - mean(prod))^2)
  stopifnot(abs(hand - r$est) < 1e-12)
  list(estimate = r$est, low = r$lower, high = r$upper, pearson = cor(ref, prod))
}

icc_a1 <- function(ref, prod) {
  r <- icc(cbind(ref, prod), model = "twoway", type = "agreement", unit = "single", conf.level = conf)
  list(estimate = r$value, low = r$lbound, high = r$ubound, f = r$Fvalue, df1 = r$df1, df2 = r$df2, p = r$p.value)
}

cutoffs <- function(ref, prod, cuts) {
  lapply(cuts, function(k) {
    up <- function(v) if (k$equalGoes == "upper") v >= k$value else v > k$value
    has_ref <- !is.na(ref)
    r <- ref[has_ref]
    p <- prod[has_ref]
    rule <- function(name) {
      keep <- if (name == "exclude") !is.na(p) else rep(TRUE, length(r))
      ru <- up(r[keep])
      # Intention-to-diagnose: no product score is the wrong side of the cut-off.
      pu <- ifelse(is.na(p[keep]), !ru, up(p[keep]))
      list(
        upperUpper = sum(ru & pu), upperLower = sum(ru & !pu), lowerUpper = sum(!ru & pu), lowerLower = sum(!ru & !pu),
        sensitivity = wil(sum(ru & pu), sum(ru)),
        specificity = wil(sum(!ru & !pu), sum(!ru)),
        overallAgreement = wil(sum(ru == pu), length(ru))
      )
    }
    list(value = k$value, equalGoes = k$equalGoes,
         analyses = list(`intention-to-diagnose` = rule("intention-to-diagnose"), exclude = rule("exclude")))
  })
}

sets <- list(
  ki67 = list(file = "ki67.csv", offset = 0.5,
              cuts = list(list(value = 5, equalGoes = "lower"), list(value = 30, equalGoes = "upper"))),
  hscore = list(file = "hscore.csv", offset = 1,
                cuts = list(list(value = 100, equalGoes = "upper"), list(value = 200, equalGoes = "upper"))),
  tps = list(file = "tps.csv", offset = 0.5,
             cuts = list(list(value = 1, equalGoes = "upper"), list(value = 50, equalGoes = "upper")))
)

out <- list(
  r = R.version.string,
  packages = list(irr = as.character(packageVersion("irr")), epiR = epir,
                  BlandAltmanLeh = as.character(packageVersion("BlandAltmanLeh")), jsonlite = as.character(packageVersion("jsonlite"))),
  alpha = 1 - conf
)
for (name in names(sets)) {
  s <- sets[[name]]
  t <- read.csv(file.path(dir, s$file), na.strings = "")
  both <- !is.na(t$reference) & !is.na(t$product)
  ref <- t$reference[both]
  prod <- t$product[both]
  out[[name]] <- list(
    offset = s$offset,
    pairs = sum(both),
    linear = ba(ref, prod, "linear", NA),
    log = ba(ref, prod, "log", s$offset),
    ccc = ccc(ref, prod),
    icc = icc_a1(ref, prod),
    cutoffs = cutoffs(t$reference, t$product, s$cuts)
  )
}
write_json(out, file.path(dir, "refs.json"), digits = I(17), auto_unbox = TRUE, pretty = TRUE)
