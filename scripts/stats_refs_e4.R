# Reference values for readers against the product on a scored endpoint (#288 E4), computed in R,
# independently of the TypeScript code.
#
#   EPIR_CCC_R=path/to/epiR/R/epi.ccc.R Rscript scripts/stats_refs_e4.R
#
# Reads tests/fixtures/readers-scored/{ki67,her2}-readers.csv (made-up scores of a reference, a product
# and three readers) and writes tests/fixtures/readers-scored/refs.json. Checked with R 4.3.3, irr 0.85,
# BlandAltmanLeh 0.3.1 (as in E2), jsonlite 2.1.0 and epiR 3.0.3's epi.ccc (its R/epi.ccc.R sourced, as
# in scripts/stats_refs_e2.R: epiR needs sf, which would not install here).
#
# - Each reader and the product against the reference, on the slides each scored with a reference:
#   Lin's CCC (epi.ccc, z-transform), ICC(A,1) (irr::icc twoway / agreement / single), the Bland-Altman
#   bias and SD (base R); on an ordinal scale weighted kappa (irr::kappa2, "squared" or "equal").
# - The comparison, on the slides with a reference, the product and every reader: the product's
#   statistic minus the mean of the readers' (point values; the interval is the app's joint patient
#   bootstrap, checked against the exhaustive reference); and at the primary cut-off sensitivity and
#   specificity, the product's minus the readers' mean.
# - Inter-reader agreement on the slides every reader scored: ICC(A,1) across the three readers
#   (irr::icc on the slides x readers matrix); on an ordinal scale Fleiss' kappa, unweighted
#   (irr::kappam.fleiss, exact = FALSE).
suppressPackageStartupMessages({
  library(irr)
  library(jsonlite)
})
source(Sys.getenv("EPIR_CCC_R"))
conf <- 0.95
dir <- "tests/fixtures/readers-scored"
readers <- c("R1", "R2", "R3")

ccc <- function(x, y) epi.ccc(x, y, ci = "z-transform", conf.level = conf)$rho.c$est
icc1 <- function(m) icc(m, model = "twoway", type = "agreement", unit = "single", conf.level = conf)

continuous <- function(t, cut) {
  num <- function(v) suppressWarnings(as.numeric(v))
  ref <- num(t$reference)
  src <- list(product = num(t$product))
  for (r in readers) src[[r]] <- num(t[[r]])
  each <- lapply(src, function(v) {
    ok <- !is.na(ref) & !is.na(v)
    d <- v[ok] - ref[ok]
    i <- icc1(cbind(ref[ok], v[ok]))
    list(n = sum(ok), ccc = ccc(ref[ok], v[ok]), icc = i$value, iccLow = i$lbound, iccHigh = i$ubound, bias = mean(d), sd = sd(d))
  })
  common <- !is.na(ref) & Reduce(`&`, lapply(src, function(v) !is.na(v)))
  up <- function(v) v >= cut
  onC <- lapply(src, function(v) {
    r <- ref[common]
    p <- v[common]
    list(ccc = ccc(r, p), icc = icc1(cbind(r, p))$value,
         sensitivity = sum(up(r) & up(p)) / sum(up(r)), specificity = sum(!up(r) & !up(p)) / sum(!up(r)))
  })
  diff <- function(k) onC$product[[k]] - mean(sapply(readers, function(r) onC[[r]][[k]]))
  all_r <- Reduce(`&`, lapply(readers, function(r) !is.na(src[[r]])))
  inter <- icc1(do.call(cbind, lapply(readers, function(r) src[[r]][all_r])))
  list(each = each, common = sum(common), onCommon = onC,
       difference = list(ccc = diff("ccc"), icc = diff("icc"), sensitivity = diff("sensitivity"), specificity = diff("specificity")),
       interReader = list(slides = sum(all_r), icc = inter$value, low = inter$lbound, high = inter$ubound))
}

ordinal <- function(t, levels, cut, weight) {
  rank <- function(v) match(v, levels)
  ref <- rank(t$reference)
  src <- list(product = rank(t$product))
  for (r in readers) src[[r]] <- rank(t[[r]])
  wk <- function(a, b) kappa2(data.frame(factor(b, levels = seq_along(levels)), factor(a, levels = seq_along(levels))), weight = weight)$value
  each <- lapply(src, function(v) {
    ok <- !is.na(ref) & !is.na(v)
    list(n = sum(ok), weighted = wk(ref[ok], v[ok]), unweighted = kappa2(data.frame(factor(v[ok], levels = seq_along(levels)), factor(ref[ok], levels = seq_along(levels))))$value)
  })
  common <- !is.na(ref) & Reduce(`&`, lapply(src, function(v) !is.na(v)))
  r0 <- rank(cut)
  onC <- lapply(src, function(v) {
    r <- ref[common]
    p <- v[common]
    list(weighted = wk(r, p), sensitivity = sum(r >= r0 & p >= r0) / sum(r >= r0), specificity = sum(r < r0 & p < r0) / sum(r < r0))
  })
  diff <- function(k) onC$product[[k]] - mean(sapply(readers, function(r) onC[[r]][[k]]))
  all_r <- Reduce(`&`, lapply(readers, function(r) !is.na(src[[r]])))
  fl <- kappam.fleiss(do.call(cbind, lapply(readers, function(r) src[[r]][all_r])))
  list(each = each, common = sum(common), onCommon = onC,
       difference = list(weighted = diff("weighted"), sensitivity = diff("sensitivity"), specificity = diff("specificity")),
       interReader = list(slides = sum(all_r), fleiss = fl$value))
}

out <- list(
  r = R.version.string,
  packages = list(irr = as.character(packageVersion("irr")), epiR = "3.0.3 (R/epi.ccc.R sourced)", jsonlite = as.character(packageVersion("jsonlite"))),
  ki67 = continuous(read.csv(file.path(dir, "ki67-readers.csv"), na.strings = "", colClasses = "character"), 30),
  her2 = ordinal(read.csv(file.path(dir, "her2-readers.csv"), na.strings = "", colClasses = "character"), c("0", "1+", "2+", "3+"), "1+", "squared")
)
write_json(out, file.path(dir, "refs.json"), digits = I(17), auto_unbox = TRUE, pretty = TRUE)
