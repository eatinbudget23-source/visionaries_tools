jQuery( function ( $ ) {
	$( '#vai-color' ).wpColorPicker();
	$( '#vai-logo-choose' ).on( 'click', function () {
		const frame = wp.media( { multiple: false, library: { type: 'image' } } );
		frame.on( 'select', function () {
			$( '#vai-logo' ).val( frame.state().get( 'selection' ).first().toJSON().url );
		} );
		frame.open();
	} );
} );
