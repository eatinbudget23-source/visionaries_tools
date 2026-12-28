<?php
/**
 * Title: Three features
 * Slug: visionaries-ai/features
 * Categories: visionaries, featured
 * Description: Three cards explaining how the assistant works.
 */
$items = array(
	array( __( 'Approved knowledge only', 'visionaries-ai' ), __( 'The assistant answers from the facts your team approves, and nothing else.', 'visionaries-ai' ) ),
	array( __( 'Checked before it is sent', 'visionaries-ai' ), __( 'Every draft is checked for unsourced prices, refund promises and links you did not approve.', 'visionaries-ai' ) ),
	array( __( 'Your team stays in charge', 'visionaries-ai' ), __( 'Anything it cannot answer goes to your inbox with the whole conversation.', 'visionaries-ai' ) ),
);
?>
<!-- wp:group {"align":"wide","anchor":"how","style":{"spacing":{"padding":{"top":"var:preset|spacing|60","bottom":"var:preset|spacing|60"}}},"layout":{"type":"constrained","contentSize":"1180px"}} -->
<div id="how" class="wp-block-group alignwide" style="padding-top:var(--wp--preset--spacing--60);padding-bottom:var(--wp--preset--spacing--60)">
<!-- wp:heading {"textAlign":"center"} --><h2 class="wp-block-heading has-text-align-center"><?php esc_html_e( 'How it works', 'visionaries-ai' ); ?></h2><!-- /wp:heading -->
<!-- wp:columns {"style":{"spacing":{"blockGap":{"left":"var:preset|spacing|40"}}}} -->
<div class="wp-block-columns">
<?php foreach ( $items as $item ) : ?>
<!-- wp:column {"className":"va-card","style":{"spacing":{"padding":{"top":"var:preset|spacing|40","bottom":"var:preset|spacing|40","left":"var:preset|spacing|40","right":"var:preset|spacing|40"}}}} -->
<div class="wp-block-column va-card" style="padding:var(--wp--preset--spacing--40)">
<!-- wp:heading {"level":3} --><h3 class="wp-block-heading"><?php echo esc_html( $item[0] ); ?></h3><!-- /wp:heading -->
<!-- wp:paragraph {"textColor":"soft"} --><p class="has-soft-color has-text-color"><?php echo esc_html( $item[1] ); ?></p><!-- /wp:paragraph -->
</div>
<!-- /wp:column -->
<?php endforeach; ?>
</div>
<!-- /wp:columns -->
</div>
<!-- /wp:group -->
