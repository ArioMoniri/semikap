# Reference values for class-aware cell-level results of an immunostain (#288 E5), computed in R,
# independently of the TypeScript code.
#
#   Rscript scripts/stats_refs_e5.R
#
# Reads tests/fixtures/cell-classes/counts.csv, the counts the matching must give on the made-up
# fixture by its construction alone (scripts/make_fixture_e5.py), and writes
# tests/fixtures/cell-classes/refs.json. Checked with R 4.3.3 and the CRAN packages irr 0.85,
# BlandAltmanLeh 0.3.1 and jsonlite 2.1.0, and epiR 3.0.3's epi.ccc. epiR itself needs sf (GDAL),
# which would not install here, so its self-contained source file R/epi.ccc.R, from the CRAN tarball
# epiR_3.0.3.tar.gz, is sourced instead when the package is missing:
#
#   EPIR_CCC_R=path/to/epiR/R/epi.ccc.R Rscript scripts/stats_refs_e5.R
#
# Per failure rule (intention-to-diagnose keeps the slide with no product output, every reference cell
# on it missed; exclusion leaves it out) and per matching rule (class-blind, or same-class, where a
# matched pair of two classes is a missed reference cell and a false positive, and a duplicate next to
# a reference cell of another class is a false positive):
# - by class: detection sensitivity (matched reference cells of the class over the reference cells of
#   the class) and PPV (product true positives of the class over its true and false positives), each
#   with the Wilson interval from stats::prop.test(correct = FALSE); false positives of the class per
#   mm2 of tissue, the ratio of sums, the per-slide median, and the Garwood exact Poisson interval
#   [qchisq(a/2, 2k)/2, qchisq(1 - a/2, 2k + 2)/2] / area;
# - among the matched pairs (class-blind only): the 3 x 3 table and class agreement with Wilson;
# - the index per slide, 100 positive / (positive + negative), excluded cells left out, from the
#   reference cells and from the product cells (true and false positives and duplicates), on the slides
#   with both: Bland-Altman bias and limits (base R, checked against BlandAltmanLeh), the Student t
#   interval of the bias and the Bland & Altman (1999) interval of each limit by hand; Lin's CCC and its
#   Fisher-z interval from epiR's epi.ccc; ICC(A,1) and its F interval from irr::icc(model = "twoway",
#   type = "agreement", unit = "single").
suppressPackageStartupMessages({
  library(irr)
  library(BlandAltmanLeh)
  library(jsonlite)
})

dir <- "tests/fixtures/cell-classes"
conf <- 0.95
alpha <- 1 - conf
z <- qnorm(1 - alpha / 2)
classes <- c("pos", "neg", "exc")

if (requireNamespace("epiR", quietly = TRUE)) {
  epi.ccc <- epiR::epi.ccc
  epir <- as.character(packageVersion("epiR"))
} else {
  source(Sys.getenv("EPIR_CCC_R"))
  epir <- "3.0.3 (R/epi.ccc.R sourced)"
}

wil <- function(x, n) {
  if (n == 0) return(list(x = x, n = n, estimate = NULL, low = NULL, high = NULL))
  ci <- as.numeric(suppressWarnings(prop.test(x, n, correct = FALSE, conf.level = conf))$conf.int)
  list(x = x, n = n, estimate = x / n, low = if (x == 0) 0 else ci[1], high = if (x == n) 1 else ci[2])
}

garwood <- function(k, area) {
  low <- if (k == 0) 0 else qchisq(alpha / 2, 2 * k) / 2
  high <- qchisq(1 - alpha / 2, 2 * k + 2) / 2
  list(k = k, area = area, estimate = k / area, low = low / area, high = high / area)
}

ba <- function(ref, prod) {
  d <- prod - ref
  n <- length(d)
  bias <- mean(d)
  s <- sd(d)
  t <- qt(1 - alpha / 2, n - 1)
  se_loa <- s * sqrt(1 / n + z^2 / (2 * (n - 1)))
  lo <- bias - z * s
  hi <- bias + z * s
  leh <- bland.altman.stats(prod, ref, two = z)
  stopifnot(abs(leh$mean.diffs - bias) < 1e-12, abs(leh$lower.limit - lo) < 1e-12, abs(leh$upper.limit - hi) < 1e-12)
  list(n = n, bias = bias, sd = s, z = z, loaLow = lo, loaHigh = hi,
       biasCi = c(bias - t * s / sqrt(n), bias + t * s / sqrt(n)),
       loaLowCi = c(lo - t * se_loa, lo + t * se_loa), loaHighCi = c(hi - t * se_loa, hi + t * se_loa))
}

ccc <- function(ref, prod) {
  r <- epi.ccc(ref, prod, ci = "z-transform", conf.level = conf)$rho.c
  n <- length(ref)
  sxy <- sum((ref - mean(ref)) * (prod - mean(prod))) / n
  hand <- 2 * sxy / (sum((ref - mean(ref))^2) / n + sum((prod - mean(prod))^2) / n + (mean(ref) - mean(prod))^2)
  stopifnot(abs(hand - r$est) < 1e-12)
  list(estimate = r$est, low = r$lower, high = r$upper, pearson = cor(ref, prod))
}

icc_a1 <- function(ref, prod) {
  r <- icc(cbind(ref, prod), model = "twoway", type = "agreement", unit = "single", conf.level = conf)
  list(estimate = r$value, low = r$lbound, high = r$ubound)
}

t <- read.csv(file.path(dir, "counts.csv"))
col <- function(prefix, a, b = NULL) t[[if (is.null(b)) paste0(prefix, "_", a) else paste0(prefix, "_", a, "_", b)]]

analysis <- function(rule, matching) {
  s <- if (rule == "exclude") t[t$failed == 0, ] else t
  g <- function(prefix, a, b = NULL) s[[if (is.null(b)) paste0(prefix, "_", a) else paste0(prefix, "_", a, "_", b)]]
  area <- sum(s$area_mm2)
  by <- lapply(seq_along(classes), function(i) {
    c <- classes[i]
    others <- classes[-i]
    ref_n <- sum(g("ref", c))
    if (matching == "class-blind") {
      matched_ref <- sum(sapply(classes, function(p) sum(g("pair", c, p))))
      tp <- sum(sapply(classes, function(r) sum(g("pair", r, c))))
      fp_slide <- g("fp", c)
    } else {
      matched_ref <- sum(g("pair", c, c))
      tp <- sum(g("pair", c, c))
      # A product cell of class c on a reference cell of another class, and a duplicate of class c next to one, are false positives.
      fp_slide <- g("fp", c) + rowSums(sapply(others, function(r) g("pair", r, c) + g("dupref", c, r)))
    }
    fp <- sum(fp_slide)
    list(class = c,
         sensitivity = wil(matched_ref, ref_n),
         ppv = wil(tp, tp + fp),
         falsePositives = c(garwood(fp, area), list(median = median(fp_slide / s$area_mm2), perSlide = fp / nrow(s))))
  })
  table <- t(sapply(classes, function(r) sapply(classes, function(p) sum(g("pair", r, p)))))
  out <- list(slides = nrow(s), byClass = by)
  if (matching == "class-blind") out$confusion <- unname(table)
  if (matching == "class-blind") out$classAgreement <- wil(sum(diag(table)), sum(table))
  out
}

# The index, from the cells alone: the same under both rules and both matchings (a product cell is
# counted whatever it matched), on the slides with an index from both.
prod_count <- function(c) {
  tp <- rowSums(sapply(classes, function(r) col("pair", r, c)))
  tp + col("fp", c) + col("dup", c)
}
ref_index <- 100 * t$ref_pos / (t$ref_pos + t$ref_neg)
prod_index <- 100 * prod_count("pos") / (prod_count("pos") + prod_count("neg"))
both <- t$failed == 0 & (t$ref_pos + t$ref_neg) > 0 & (prod_count("pos") + prod_count("neg")) > 0
ref <- ref_index[both]
prod <- prod_index[both]

out <- list(
  r = R.version.string,
  packages = list(irr = as.character(packageVersion("irr")), epiR = epir,
                  BlandAltmanLeh = as.character(packageVersion("BlandAltmanLeh")), jsonlite = as.character(packageVersion("jsonlite"))),
  alpha = alpha,
  analyses = list(
    `class-blind` = list(`intention-to-diagnose` = analysis("intention-to-diagnose", "class-blind"), exclude = analysis("exclude", "class-blind")),
    `same-class` = list(`intention-to-diagnose` = analysis("intention-to-diagnose", "same-class"), exclude = analysis("exclude", "same-class"))
  ),
  index = list(slides = t$slide[both], reference = ref, product = prod, leftOut = sum(!both),
               limits = ba(ref, prod), ccc = ccc(ref, prod), icc = icc_a1(ref, prod))
)
write_json(out, file.path(dir, "refs.json"), digits = I(17), auto_unbox = TRUE, pretty = TRUE)
